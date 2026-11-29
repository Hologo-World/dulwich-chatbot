// GET /api/dcb-search?q=year 4 music lessons
// Verified DCB passages for the voice agent (local knowledge file, or live pages).
import { searchKnowledge } from "./_knowledge.js";
import { cors, params } from "./_http.js";

export default async function handler(req, res) {
  if (cors(req, res)) return;
  const q = String(params(req).q || params(req).query || "").slice(0, 200);
  if (!q.trim()) return res.status(400).json({ error: "Missing q" });
  try {
    const started = Date.now();
    const { mode, results } = await searchKnowledge(q);
    res.status(200).json({
      query: q,
      mode,
      ms: Date.now() - started,
      results,
      note: results.length
        ? "Answer only from these passages."
        : "No verified DCB information found for this. Say so, and offer what you do know or a video call with Admissions.",
    });
  } catch (err) {
    console.error("[dcb-search]", err);
    res.status(500).json({ error: "Search failed", results: [] });
  }
}
