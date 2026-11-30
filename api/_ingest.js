// ─────────────────────────────────────────────────────────────
// Reading documents into knowledge passages. Shared by the build script
// (scripts/build-knowledge.mjs) and the dashboard's "Publish" step
// (api/kb.js), which adds one approved document to the index.
// ─────────────────────────────────────────────────────────────
import fs from "node:fs";
import path from "node:path";
import { forgetKnowledgeCache, pageText } from "./_knowledge.js";
import { db, ensureSchema, insertMany, setMeta, useMySQL } from "./_db.js";

export const INDEX_FILE = path.join(process.cwd(), "knowledge", "index.json");

// Split text into passages of about 900 characters, on paragraph boundaries
export function chunk(text, size = 900) {
  const paras = String(text)
    .split(/\n+/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 20);
  const out = [];
  let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length > size) {
      out.push(cur.trim());
      cur = "";
    }
    // a very long paragraph is split on sentences
    if (p.length > size * 1.5) {
      for (const s of p.split(/(?<=[.!?。！？])\s+/)) {
        if (cur.length + s.length > size) {
          if (cur) out.push(cur.trim());
          cur = "";
        }
        cur += s + " ";
      }
    } else {
      cur += p + "\n";
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Text from a PDF. Works with pdf-parse version 2 (PDFParse class) and
// version 1 (a function, loaded from its lib file).
export async function pdfText(buffer) {
  let mod;
  try {
    mod = await import("pdf-parse");
  } catch {
    throw new Error('run "npm install pdf-parse" to read PDFs');
  }
  if (mod.PDFParse) {
    const parser = new mod.PDFParse({ data: new Uint8Array(buffer) });
    try {
      const result = await parser.getText();
      return result.text || "";
    } finally {
      await parser.destroy?.();
    }
  }
  const v1 =
    mod.default || (await import("pdf-parse/lib/pdf-parse.js")).default;
  return (await v1(buffer)).text || "";
}

// Drafts aren't verified yet: left out unless --include-drafts is given
export const isDraft = (file) =>
  /(^|[-_\s])draft([-_\s.]|$)/i.test(path.basename(file));

export async function readFile(file) {
  const ext = path.extname(file).toLowerCase();
  const name = path
    .basename(file, ext)
    .replace(/\.(pdf|docx|xlsx|md)$/i, "") // "…List-.pdf.pdf"
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (ext === ".md" || ext === ".txt")
    return [{ title: name, text: fs.readFileSync(file, "utf8") }];
  if (ext === ".html" || ext === ".htm") {
    const html = fs.readFileSync(file, "utf8");
    const title =
      (html.match(/<title>([^<]+)<\/title>/i) || [])[1]?.trim() || name;
    return [{ title, text: pageText(html) }];
  }
  if (ext === ".json") {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const items = Array.isArray(data)
      ? data
      : data.items || data.documents || data.pages || data.chunks || [];
    return items
      .map((it, i) => ({
        title: it.title || it.name || `${name} ${i + 1}`,
        url: it.url || it.source_url || it.sourceUrl || null,
        text: it.text || it.content || it.body || "",
      }))
      .filter((it) => it.text);
  }
  if (ext === ".pdf") {
    try {
      const text = await pdfText(fs.readFileSync(file));
      if (!text.trim()) {
        console.log(
          `  ! ${path.basename(file)}: no text found (probably a scanned image PDF)`,
        );
        return [];
      }
      return [{ title: name, text }];
    } catch (err) {
      console.log(
        `  ! ${path.basename(file)}: could not read this PDF (${err.message})`,
      );
      return [];
    }
  }
  if (ext === ".docx") {
    try {
      const mammoth = await import("mammoth");
      const { value } = await mammoth.extractRawText({ path: file });
      return [{ title: name, text: value }];
    } catch (err) {
      console.log(
        `  ! ${path.basename(file)}: run "npm install mammoth" to read Word files (${err.message})`,
      );
      return [];
    }
  }
  return [];
}

// Add one document's passages to the knowledge (MySQL, or knowledge/index.json),
// replacing any earlier version of the same source. Returns the passages added.
export async function publishFile(file, sourceLabel) {
  const docs = await readFile(file);
  const rows = [];
  docs.forEach((doc) =>
    chunk(doc.text).forEach((text, i) =>
      rows.push({
        title: doc.title,
        url: doc.url || null,
        source: sourceLabel,
        part: i + 1,
        text,
      }),
    ),
  );
  if (useMySQL()) {
    await ensureSchema();
    await db().query("DELETE FROM knowledge_chunks WHERE source = ?", [
      sourceLabel,
    ]);
    await insertMany(
      "INSERT INTO knowledge_chunks (source, title, url, part, text) VALUES ?",
      rows.map((r) => [r.source, r.title, r.url, r.part, r.text]),
    );
    await setMeta("knowledge_updated", new Date().toISOString());
    forgetKnowledgeCache();
    return rows.length;
  }
  const index = fs.existsSync(INDEX_FILE)
    ? JSON.parse(fs.readFileSync(INDEX_FILE, "utf8"))
    : { builtAt: new Date().toISOString(), chunks: [] };
  index.chunks = index.chunks.filter((c) => c.source !== sourceLabel);
  rows.forEach((r, i) => index.chunks.push({ id: `${Date.now()}-${i}`, ...r }));
  index.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(INDEX_FILE), { recursive: true });
  fs.writeFileSync(INDEX_FILE, JSON.stringify(index, null, 1));
  return rows.length;
}

// Remove a document's passages (e.g. when it's withdrawn)
export async function unpublishSource(sourceLabel) {
  if (useMySQL()) {
    await ensureSchema();
    const [r] = await db().query(
      "DELETE FROM knowledge_chunks WHERE source = ?",
      [sourceLabel],
    );
    await setMeta("knowledge_updated", new Date().toISOString());
    forgetKnowledgeCache();
    return r.affectedRows;
  }
  if (!fs.existsSync(INDEX_FILE)) return 0;
  const index = JSON.parse(fs.readFileSync(INDEX_FILE, "utf8"));
  const before = index.chunks.length;
  index.chunks = index.chunks.filter((c) => c.source !== sourceLabel);
  fs.writeFileSync(INDEX_FILE, JSON.stringify(index, null, 1));
  return before - index.chunks.length;
}

// The build script's output: replace the built knowledge in one go.
// Documents published from the dashboard ("upload:…") are kept.
export async function saveBuiltKnowledge(chunks, images) {
  if (useMySQL()) {
    await ensureSchema();
    await db().query(
      "DELETE FROM knowledge_chunks WHERE source NOT LIKE 'upload:%'",
    );
    await insertMany(
      "INSERT INTO knowledge_chunks (source, title, url, part, text) VALUES ?",
      chunks.map((c) => [c.source, c.title, c.url, c.part, c.text]),
    );
    if (images) {
      await db().query("DELETE FROM knowledge_images");
      await insertMany(
        "INSERT INTO knowledge_images (url, alt, page, page_title) VALUES ?",
        images.map((i) => [i.url, i.alt, i.page, i.pageTitle]),
      );
      await setMeta("images_updated", new Date().toISOString());
    }
    await setMeta("knowledge_updated", new Date().toISOString());
    return "mysql";
  }
  fs.mkdirSync(path.dirname(INDEX_FILE), { recursive: true });
  fs.writeFileSync(
    INDEX_FILE,
    JSON.stringify({ builtAt: new Date().toISOString(), chunks }, null, 1),
  );
  if (images) {
    fs.writeFileSync(
      path.join(path.dirname(INDEX_FILE), "images.json"),
      JSON.stringify({ builtAt: new Date().toISOString(), images }, null, 1),
    );
  }
  return "file";
}
