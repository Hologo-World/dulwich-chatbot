// ─────────────────────────────────────────────────────────────
// Storage for the dashboard: analytics events and the knowledge-base
// approval workflow.
//   • MySQL when DATABASE_URL is set (production VM)
//   • Upstash Redis when UPSTASH_REDIS_REST_URL / _TOKEN are set (Vercel)
//   • otherwise JSON files in data/ (your Mac, `npm run dev`)
//   • otherwise memory (lost on restart)
// ─────────────────────────────────────────────────────────────
import fs from "node:fs";
import path from "node:path";
import { db, ensureSchema, insertMany, toSqlTime, useMySQL } from "./_db.js";

const URL_ = process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const DATA = path.join(process.cwd(), "data");
const memory = {};

async function redis(commands) {
  const r = await fetch(`${URL_}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`Upstash ${r.status}`);
  return (await r.json()).map((x) => x.result);
}

function readFile(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, name), "utf8"));
  } catch {
    return memory[name] ?? fallback;
  }
}
function writeFile(name, value) {
  memory[name] = value;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(path.join(DATA, name), JSON.stringify(value));
  } catch {
    /* read-only (e.g. Vercel without Upstash): memory only */
  }
}

export const storeKind = () =>
  useMySQL() ? "mysql" : URL_ && TOKEN ? "upstash" : "file";

// ── Events (append-only list) ──
const MAX_EVENTS = 20000;
export async function addEvents(events) {
  if (!events.length) return;
  if (useMySQL()) {
    await ensureSchema();
    await insertMany(
      "INSERT INTO events (type, at, sid, props) VALUES ?",
      events.map((e) => [
        e.type,
        toSqlTime(e.at),
        e.sid || null,
        JSON.stringify(e.props || {}),
      ]),
    );
    return;
  }
  if (URL_ && TOKEN) {
    await redis([
      ["RPUSH", "compass:events", ...events.map((e) => JSON.stringify(e))],
      ["LTRIM", "compass:events", String(-MAX_EVENTS), "-1"],
    ]);
    return;
  }
  const all = readFile("events.json", []);
  all.push(...events);
  writeFile("events.json", all.slice(-MAX_EVENTS));
}
// days: only events from the last N days (the dashboard shows at most 8 weeks)
export async function listEvents(days = 90) {
  if (useMySQL()) {
    await ensureSchema();
    const [rows] = await db().query(
      "SELECT type, at, sid, props FROM events WHERE at >= (UTC_TIMESTAMP(3) - INTERVAL ? DAY) ORDER BY at",
      [days],
    );
    return rows.map((r) => ({
      type: r.type,
      at: new Date(r.at).toISOString(),
      sid: r.sid,
      props: typeof r.props === "string" ? JSON.parse(r.props) : r.props || {},
    }));
  }
  if (URL_ && TOKEN) {
    const [items] = await redis([["LRANGE", "compass:events", "0", "-1"]]);
    return (items || []).map((s) => JSON.parse(s));
  }
  return readFile("events.json", []);
}

// ── Small JSON documents (e.g. the knowledge-base workflow) ──
export async function getDoc(key, fallback) {
  if (useMySQL()) {
    await ensureSchema();
    const [rows] = await db().query("SELECT v FROM docs WHERE k = ?", [key]);
    if (!rows.length) return fallback;
    return typeof rows[0].v === "string" ? JSON.parse(rows[0].v) : rows[0].v;
  }
  if (URL_ && TOKEN) {
    const [v] = await redis([["GET", `compass:${key}`]]);
    return v ? JSON.parse(v) : fallback;
  }
  return readFile(`${key}.json`, fallback);
}
export async function setDoc(key, value) {
  if (useMySQL()) {
    await ensureSchema();
    await db().query(
      "INSERT INTO docs (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)",
      [key, JSON.stringify(value)],
    );
    return;
  }
  if (URL_ && TOKEN) {
    await redis([["SET", `compass:${key}`, JSON.stringify(value)]]);
    return;
  }
  writeFile(`${key}.json`, value);
}

// ── Uploaded documents (the original files) ──
export async function saveFile(name, buffer) {
  if (useMySQL()) {
    await ensureSchema();
    await db().query(
      "INSERT INTO kb_files (name, content) VALUES (?, ?) ON DUPLICATE KEY UPDATE content = VALUES(content), uploaded_at = CURRENT_TIMESTAMP",
      [name, buffer],
    );
    return;
  }
  const dir = path.join(process.cwd(), "knowledge", "pending");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buffer);
}
export async function loadFile(name) {
  if (useMySQL()) {
    await ensureSchema();
    const [rows] = await db().query(
      "SELECT content FROM kb_files WHERE name = ?",
      [name],
    );
    return rows[0]?.content || null;
  }
  for (const dir of ["pending", path.join("sources", "approved")]) {
    const f = path.join(process.cwd(), "knowledge", dir, name);
    if (fs.existsSync(f)) return fs.readFileSync(f);
  }
  return null;
}
