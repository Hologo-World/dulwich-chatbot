// POST /api/cancel-meeting  { eventId }
// Cancels a video call booked through Compass (when the parent replaces it
// with another time). Google emails the cancellation to the parent.
import { CALENDAR_ID, calendar, cors, params } from "./_google.js";

export default async function handler(req, res) {
  if (cors(req, res)) return;
  const eventId = String(params(req).eventId || "").replace(
    /[^a-zA-Z0-9_-]/g,
    "",
  );
  if (!eventId) return res.status(400).json({ error: "Missing eventId" });
  try {
    const cal = calendar();
    // Only events Compass created (their description says so) can be cancelled
    const { data: event } = await cal.events.get({
      calendarId: CALENDAR_ID,
      eventId,
    });
    if (!String(event.description || "").includes("Booked by the DCB Lion")) {
      return res
        .status(403)
        .json({
          error: "Only bookings made by the Lion can be cancelled here.",
        });
    }
    await cal.events.delete({
      calendarId: CALENDAR_ID,
      eventId,
      sendUpdates: "all",
    });
    res.status(200).json({ cancelled: true });
  } catch (err) {
    console.error("[cancel-meeting]", err);
    res
      .status(500)
      .json({ error: "The earlier booking could not be cancelled." });
  }
}
