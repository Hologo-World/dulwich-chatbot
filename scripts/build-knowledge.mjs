// ─────────────────────────────────────────────────────────────
// Builds the local knowledge index the voice agent searches:
//   npm run build:knowledge            (files + DCB website pages)
//   npm run build:knowledge -- --no-web  (files only)
//   npm run build:knowledge -- --include-drafts  (also files named DRAFT)
//
// Sources:
//   1. Every file in knowledge/sources/ (and its subfolders):
//        .pdf .docx .md .txt .html .htm .json
//      Put the documents from Akema's knowledge base here, or Akema's export.
//      JSON: an array of { title, url?, text } (or { items: [...] }).
//   2. The verified DCB pages listed in voice/persona.md (unless --no-web).
//
// Output: knowledge/index.json — passages ("chunks") with title, url, source.
// Re-run whenever the documents or DCB's website change.
// ─────────────────────────────────────────────────────────────
import fs from "node:fs";
import path from "node:path";
import { fetchPageFull, pageText, verifiedPages } from "../api/_knowledge.js";

const ROOT = process.cwd();
const SOURCES = path.join(ROOT, "knowledge", "sources");
const OUT = path.join(ROOT, "knowledge", "index.json");
const NO_WEB = process.argv.includes("--no-web");

// Split text into passages of about 900 characters, on paragraph boundaries
function chunk(text, size = 900) {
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
async function pdfText(buffer) {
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
const INCLUDE_DRAFTS = process.argv.includes("--include-drafts");
const isDraft = (file) =>
  /(^|[-_\s])draft([-_\s.]|$)/i.test(path.basename(file));

async function readFile(file) {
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

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((d) =>
      d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)],
    );
}

const chunks = [];
const images = []; // photos from DCB's pages, with their descriptions
const add = (doc, source) =>
  chunk(doc.text).forEach((text, i) =>
    chunks.push({
      id: `${chunks.length}`,
      title: doc.title,
      url: doc.url || null,
      source,
      part: i + 1,
      text,
    }),
  );

// 1. Documents
const all = walk(SOURCES).filter((f) => !path.basename(f).startsWith("."));
const drafts = all.filter(isDraft);
const files = INCLUDE_DRAFTS ? all : all.filter((f) => !isDraft(f));
console.log(`Reading ${files.length} file(s) from knowledge/sources…`);
if (drafts.length && !INCLUDE_DRAFTS) {
  console.log(
    `  (left out ${drafts.length} DRAFT file(s); add --include-drafts to include them)`,
  );
}
for (const f of files) {
  const docs = await readFile(f);
  docs.forEach((d) => add(d, path.relative(ROOT, f)));
  if (docs.length)
    console.log(
      `  ✓ ${path.relative(SOURCES, f)} (${docs.length} document${docs.length > 1 ? "s" : ""})`,
    );
}

// 2. DCB website pages
if (!NO_WEB) {
  const pages = verifiedPages();
  console.log(`\nReading ${pages.length} verified DCB pages…`);
  for (const p of pages) {
    try {
      const { text, images: imgs } = await fetchPageFull(p.url, 15000);
      add({ title: p.title, url: p.url, text }, "website");
      imgs.forEach((img) => {
        if (!images.some((i) => i.url === img.url))
          images.push({ ...img, page: p.url, pageTitle: p.title });
      });
      console.log(
        `  ✓ ${p.title}${imgs.length ? ` (${imgs.length} photos)` : ""}`,
      );
    } catch (err) {
      console.log(`  ✗ ${p.title}: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 800)); // be gentle with DCB's server
  }
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(
  OUT,
  JSON.stringify({ builtAt: new Date().toISOString(), chunks }, null, 1),
);
console.log(`\nSaved ${chunks.length} passages to knowledge/index.json`);
if (!NO_WEB) {
  fs.writeFileSync(
    path.join(ROOT, "knowledge", "images.json"),
    JSON.stringify({ builtAt: new Date().toISOString(), images }, null, 1),
  );
  console.log(`Saved ${images.length} photos to knowledge/images.json`);
}
