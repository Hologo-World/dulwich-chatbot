// POST /api/kb-upload  { name, contentBase64, by }
// A contributor uploads a document. It's saved as pending (not yet used by
// the Lion), read, and classified by AI: section, topics, journey stages,
// content type and warnings. An approver then reviews it (api/kb.js).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFile } from "./_ingest.js";
import { getDoc, saveFile, setDoc } from "./_store.js";
import { cors, params } from "./_http.js";

// Read a document's text from a temporary copy (the original is stored by saveFile)
export async function readBuffer(name, buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compass-"));
  const file = path.join(dir, name);
  try {
    fs.writeFileSync(file, buffer);
    return await readFile(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const MODEL = process.env.OPENAI_CHAT_MODEL || "gpt-6-luna";
const ALLOWED = /\.(pdf|docx|md|txt|html?)$/i;

async function classify(title, text) {
  if (!process.env.OPENAI_API_KEY) return null;
  const prompt = `You help Dulwich College Beijing (DCB) review documents before they're added to the knowledge base of "the Lion", a guide for prospective families.
Read the document and return ONLY a JSON object with these keys:
"summary": one plain sentence on what it is;
"section": one of "DUCKS (ages 2-7)", "Junior School (Years 3-6)", "Senior School (Years 7-13)", "Whole college";
"topics": up to 6 short topics, e.g. "swimming", "admissions", "Mandarin";
"journeyStages": any of "Right now", "Joining and settling in", "Developing interests", "Beyond the classroom", "Growing through school", "Looking ahead";
"contentType": one of "policy", "brochure", "curriculum guide", "calendar", "news", "interview", "presentation", "other";
"audience": "parents", "students", "staff" or "mixed";
"warnings": a list of things an approver should check, such as named staff (who may have left), prices or fees, dates that may be out of date, personal data about students, or internal-only content. Empty list if none.

Title: ${title}
Document (start):
${text.slice(0, 7000)}`;
  const r = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      input: prompt,
      reasoning: { effort: "low" },
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error?.message || "classification failed");
  const out = (data.output || [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content || [])
    .map((c) => c.text || "")
    .join("");
  const json = out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1);
  return JSON.parse(json);
}

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const p = params(req);
  const name = path
    .basename(String(p.name || ""))
    .replace(/[^\w.\- ]+/g, "")
    .slice(0, 120);
  if (!name || !ALLOWED.test(name)) {
    return res
      .status(400)
      .json({
        error: "Upload a PDF, Word (.docx), Markdown, text or HTML file.",
      });
  }
  const buffer = Buffer.from(String(p.contentBase64 || ""), "base64");
  if (!buffer.length)
    return res.status(400).json({ error: "The file is empty." });

  try {
    await saveFile(name, buffer); // MySQL, or knowledge/pending/ on this computer
    const docs = await readBuffer(name, buffer);
    const text = docs.map((d) => d.text).join("\n");
    if (!text.trim()) {
      return res
        .status(400)
        .json({
          error:
            "No text could be read from this file (a scanned PDF needs OCR first).",
        });
    }
    let tags = null;
    try {
      tags = await classify(docs[0]?.title || name, text);
    } catch (err) {
      console.warn("[kb-upload] classification skipped:", err.message);
    }
    const items = await getDoc("kb-workflow", []);
    const item = {
      id: `kb-${Date.now()}`,
      file: name,
      title: docs[0]?.title || name,
      characters: text.length,
      uploadedBy: String(p.by || "Contributor").slice(0, 60),
      uploadedAt: new Date().toISOString(),
      status: "in_review",
      tags,
      history: [
        {
          at: new Date().toISOString(),
          by: String(p.by || "Contributor").slice(0, 60),
          action: "Uploaded for review",
        },
      ],
    };
    await setDoc("kb-workflow", [
      item,
      ...items.filter((i) => i.file !== name),
    ]);
    res.status(200).json({ item });
  } catch (err) {
    console.error("[kb-upload]", err);
    const readOnly = /EROFS|EACCES|read-only/i.test(String(err.message));
    res.status(500).json({
      error: readOnly
        ? "Uploads need the local server for now (this hosted preview is read-only)."
        : "The file could not be processed.",
    });
  }
}
