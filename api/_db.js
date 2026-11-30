// ─────────────────────────────────────────────────────────────
// MySQL connection and tables. Used whenever DATABASE_URL is set, e.g.
//   DATABASE_URL=mysql://compass:password@127.0.0.1:3306/compass
// Tables are created automatically the first time they're needed
// (the same SQL is in deploy/schema.sql).
// ─────────────────────────────────────────────────────────────
import mysql from "mysql2/promise";

export const useMySQL = () => !!process.env.DATABASE_URL;

// A database on this same machine (your Mac, or MySQL on the VM itself):
// the connection never leaves the computer, so fetching MySQL's public key
// for password authentication is safe. Remote databases must use TLS
// (DATABASE_SSL=true) instead.
function isLocalDatabase(url) {
  try {
    return ["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

let pool = null;
export function db() {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    pool = mysql.createPool({
      uri: url,
      connectionLimit: Number(process.env.DATABASE_POOL || 10),
      charset: "utf8mb4",
      timezone: "Z", // store and read times as UTC
      dateStrings: false,
      ...(isLocalDatabase(url) ? { allowPublicKeyRetrieval: true } : {}),
      ...(process.env.DATABASE_SSL === "true"
        ? { ssl: { rejectUnauthorized: true } }
        : {}),
    });
  }
  return pool;
}

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS events (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    type VARCHAR(40) NOT NULL,
    at DATETIME(3) NOT NULL,
    sid VARCHAR(40),
    props JSON,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX events_at (at),
    INDEX events_type (type)
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS docs (
    k VARCHAR(80) PRIMARY KEY,
    v JSON NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS knowledge_chunks (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    source VARCHAR(400) NOT NULL,
    title VARCHAR(400),
    url VARCHAR(700),
    part INT,
    text MEDIUMTEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX chunks_source (source(191))
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS knowledge_images (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    url VARCHAR(700) NOT NULL,
    alt VARCHAR(700),
    page VARCHAR(700),
    page_title VARCHAR(400)
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS kb_files (
    name VARCHAR(200) PRIMARY KEY,
    content MEDIUMBLOB NOT NULL,
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS meta (
    k VARCHAR(60) PRIMARY KEY,
    v VARCHAR(200)
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
];

let ready = null;
export function ensureSchema() {
  if (!ready) {
    ready = (async () => {
      for (const sql of SCHEMA) await db().query(sql);
    })().catch((err) => {
      ready = null; // try again next time
      throw err;
    });
  }
  return ready;
}

// ISO time → MySQL DATETIME(3) (UTC)
export const toSqlTime = (iso) => {
  const d = new Date(iso);
  return (isNaN(d) ? new Date() : d)
    .toISOString()
    .replace("T", " ")
    .replace("Z", "");
};

// Insert many rows in batches
export async function insertMany(sql, rows, batch = 500) {
  for (let i = 0; i < rows.length; i += batch) {
    await db().query(sql, [rows.slice(i, i + batch)]);
  }
}

export async function setMeta(k, v) {
  await db().query(
    "INSERT INTO meta (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)",
    [k, String(v)],
  );
}
export async function getMeta(k) {
  const [rows] = await db().query("SELECT v FROM meta WHERE k = ?", [k]);
  return rows[0]?.v ?? null;
}
