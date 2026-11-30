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
import { fetchPageFull, verifiedPages } from "../api/_knowledge.js";
import {
  chunk,
  isDraft,
  readFile,
  saveBuiltKnowledge,
} from "../api/_ingest.js";

const INCLUDE_DRAFTS = process.argv.includes("--include-drafts");

const ROOT = process.cwd();
const SOURCES = path.join(ROOT, "knowledge", "sources");
const OUT = path.join(ROOT, "knowledge", "index.json");
const NO_WEB = process.argv.includes("--no-web");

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
        `  ✓ ${p.title}${imgs.length ? ` (${imgs.length} photo${imgs.length > 1 ? 's' : ''})` : ''}`,
      );
    } catch (err) {
      console.log(`  ✗ ${p.title}: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 800)); // be gentle with DCB's server
  }
}

const where = await saveBuiltKnowledge(chunks, NO_WEB ? null : images);
console.log(
  `\nSaved ${chunks.length} passages${NO_WEB ? "" : ` and ${images.length} photos`} to ${where === "mysql" ? "MySQL" : "knowledge/index.json"}`,
);
process.exit(0); // close the database connection
