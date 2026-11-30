// GET  /api/kb   the knowledge base: published documents and the review queue
// POST /api/kb   { action: approve | reject | publish | withdraw, id, by, role, note }
// Roles (demo): contributors upload; approvers approve, reject, publish, withdraw.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db, ensureSchema, getMeta, useMySQL } from "./_db.js";
import { INDEX_FILE, publishFile, unpublishSource } from "./_ingest.js";
import { getDoc, loadFile, setDoc, storeKind } from "./_store.js";
import { cors, params } from "./_http.js";

const PENDING = path.join(process.cwd(), "knowledge", "pending");
const APPROVED = path.join(process.cwd(), "knowledge", "sources", "approved");

async function publishedDocuments() {
  if (useMySQL()) {
    await ensureSchema();
    const [rows] = await db().query(
      'SELECT source, MIN(title) AS title, MIN(url) AS url, COUNT(*) AS passages FROM knowledge_chunks GROUP BY source, IF(source = "website", url, "")',
    );
    return {
      builtAt: await getMeta("knowledge_updated"),
      documents: rows.map((r) => ({
        title: r.title,
        source: r.source,
        url: r.url,
        kind:
          r.source === "website"
            ? "Web page"
            : r.source.startsWith("upload:")
              ? "Uploaded document"
              : "Document",
        passages: Number(r.passages),
      })),
    };
  }
  if (!fs.existsSync(INDEX_FILE)) return { builtAt: null, documents: [] };
  const index = JSON.parse(fs.readFileSync(INDEX_FILE, "utf8"));
  const bySource = new Map();
  for (const c of index.chunks || []) {
    const key = c.source === "website" ? c.url : c.source;
    const d = bySource.get(key) || {
      title: c.title,
      source: c.source,
      url: c.url,
      kind: c.source === "website" ? "Web page" : "Document",
      passages: 0,
    };
    d.passages++;
    bySource.set(key, d);
  }
  return {
    builtAt: index.updatedAt || index.builtAt,
    documents: [...bySource.values()],
  };
}

const CAN = {
  approve: ["Approver", "Administrator"],
  reject: ["Approver", "Administrator"],
  publish: ["Approver", "Administrator"],
  withdraw: ["Approver", "Administrator"],
};

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method === "GET") {
    try {
      return res
        .status(200)
        .json({
          ...(await publishedDocuments()),
          workflow: await getDoc("kb-workflow", []),
          store: storeKind(),
        });
    } catch (err) {
      console.error("[kb]", err);
      return res
        .status(500)
        .json({ error: "Could not read the knowledge base" });
    }
  }
  if (req.method !== "POST")
    return res.status(405).json({ error: "Use GET or POST" });

  const p = params(req);
  const action = String(p.action || "");
  const role = String(p.role || "");
  const by = String(p.by || role || "Someone").slice(0, 60);
  if (!CAN[action]) return res.status(400).json({ error: "Unknown action" });
  if (!CAN[action].includes(role)) {
    return res
      .status(403)
      .json({
        error: `Only an approver or administrator can ${action} documents.`,
      });
  }
  const items = await getDoc("kb-workflow", []);
  const item = items.find((i) => i.id === p.id);
  if (!item) return res.status(404).json({ error: "Document not found" });
  const log = (text) =>
    item.history.push({
      at: new Date().toISOString(),
      by,
      action: text,
      note: p.note || undefined,
    });

  try {
    if (action === "approve") {
      item.status = "approved";
      log("Approved");
    } else if (action === "reject") {
      item.status = "rejected";
      log("Sent back");
    } else if (action === "publish") {
      if (item.status !== "approved")
        return res
          .status(400)
          .json({ error: "Approve the document before publishing it." });
      if (useMySQL()) {
        // The original file is in MySQL: read it from a temporary copy
        const buffer = await loadFile(item.file);
        if (!buffer)
          return res
            .status(404)
            .json({ error: "The uploaded file is missing. Upload it again." });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compass-"));
        try {
          const tmp = path.join(dir, item.file);
          fs.writeFileSync(tmp, buffer);
          item.source = `upload:${item.file}`;
          item.passages = await publishFile(tmp, item.source);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      } else {
        fs.mkdirSync(APPROVED, { recursive: true });
        const from = path.join(PENDING, item.file);
        const to = path.join(APPROVED, item.file);
        if (fs.existsSync(from)) fs.renameSync(from, to);
        item.source = path.relative(process.cwd(), to);
        item.passages = await publishFile(to, item.source);
      }
      item.status = "published";
      log(`Published (${item.passages} passages now used by the Lion)`);
    } else if (action === "withdraw") {
      if (item.source) await unpublishSource(item.source);
      item.status = "withdrawn";
      log("Withdrawn from the Lion");
    }
    await setDoc("kb-workflow", items);
    res.status(200).json({ item });
  } catch (err) {
    console.error("[kb]", err);
    res.status(500).json({ error: `Could not ${action} the document.` });
  }
}
