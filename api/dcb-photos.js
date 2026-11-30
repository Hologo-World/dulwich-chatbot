// GET /api/dcb-photos?q=3D printers[&limit=8][&page=https://beijing.dulwich.org/…]
// Photos from DCB's website whose descriptions match, for the voice agent's
// show_photos tool. Built by `npm run build:knowledge` (knowledge/images.json).
import { searchPhotos } from "./_knowledge.js";
import { cors, params } from "./_http.js";

export default async function handler(req, res) {
  if (cors(req, res)) return;
  const q = String(params(req).q || params(req).query || "").slice(0, 200);
  if (!q.trim()) return res.status(400).json({ error: "Missing q" });
  const limit = Math.min(12, Math.max(1, Number(params(req).limit) || 4));
  const page = params(req).page ? String(params(req).page) : null;
  const { photos, tour } = await searchPhotos(q, limit, page);
  res.status(200).json({
    query: q,
    photos: photos.map(({ url, alt, page, pageTitle }) => ({
      url,
      alt,
      page,
      pageTitle,
    })),
    tour,
    note: photos.length
      ? `${photos.length} matching photo(s) are now on the parent's screen.${tour ? " The virtual campus tour is also there." : ""}`
      : tour
        ? "No photos of exactly this, but the virtual campus tour is on the parent's screen."
        : "No DCB photos of this. Say so honestly. Don't claim anything is on screen.",
  });
}
