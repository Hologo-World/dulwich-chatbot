// Builds the local knowledge file the voice agent searches:
//   npm run build:knowledge
// Reads every verified page listed in voice/persona.md and saves its text to
// knowledge/dcb-pages.json. Re-run whenever DCB updates its website.
import fs from "node:fs";
import path from "node:path";
import { fetchPage, verifiedPages } from "../api/_knowledge.js";

const pages = verifiedPages();
const out = [];
console.log(`Reading ${pages.length} verified DCB pages…`);
for (const p of pages) {
  try {
    const text = await fetchPage(p.url, 15000);
    out.push({ ...p, text, fetchedAt: new Date().toISOString() });
    console.log(`  ✓ ${p.title} (${text.length} characters)`);
  } catch (err) {
    console.log(`  ✗ ${p.title}: ${err.message}`);
  }
  await new Promise((r) => setTimeout(r, 800)); // be gentle with DCB's server
}
fs.mkdirSync(path.join(process.cwd(), "knowledge"), { recursive: true });
fs.writeFileSync(
  path.join(process.cwd(), "knowledge", "dcb-pages.json"),
  JSON.stringify({ builtAt: new Date().toISOString(), pages: out }, null, 2),
);
console.log(`\nSaved ${out.length} pages to knowledge/dcb-pages.json`);
