// POST /api/events  { events: [{ type, props, at, sid }] }  (from Compass pages)
// GET  /api/events  (the admin dashboard; needs the admin key if ADMIN_KEY is set)
import { addEvents, listEvents, storeKind } from "./_store.js";
import { cors, params } from "./_http.js";

const TYPES = new Set([
  "journey",
  "card_view",
  "question",
  "gap",
  "cta",
  "voice_call",
  "meeting_booked",
  "report",
  "language",
  "photo_view",
  "tour_open",
]);

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method === "POST") {
    const list = (Array.isArray(params(req).events) ? params(req).events : [])
      .slice(0, 50)
      .filter((e) => e && TYPES.has(e.type))
      .map((e) => ({
        type: e.type,
        at:
          typeof e.at === "string"
            ? e.at.slice(0, 30)
            : new Date().toISOString(),
        sid: String(e.sid || "").slice(0, 40),
        props:
          JSON.stringify(e.props || {}).length <= 2000
            ? e.props || {}
            : { truncated: true },
      }));
    try {
      await addEvents(list);
      return res.status(200).json({ stored: list.length });
    } catch (err) {
      console.error("[events]", err);
      return res.status(500).json({ error: "Could not store events" });
    }
  }
  if (
    process.env.ADMIN_KEY &&
    req.headers["x-admin-key"] !== process.env.ADMIN_KEY
  ) {
    return res.status(401).json({ error: "Admin key required" });
  }
  try {
    res.status(200).json({ store: storeKind(), events: await listEvents() });
  } catch (err) {
    console.error("[events]", err);
    res.status(500).json({ error: "Could not read events" });
  }
}
