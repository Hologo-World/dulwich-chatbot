// POST /api/book-meeting  (GET with the same query parameters also works)
// Books a Google Meet video call with Admissions and invites the parent.
// Params: parentName, email, start (ISO time from /api/meeting-slots),
//         childName?, yearGroup?, topic?
import { DateTime } from "luxon";
import {
  CALENDAR_ID,
  MINUTES,
  TZ,
  busyBetween,
  calendar,
  cors,
  overlaps,
  params,
} from "./_google.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const clean = (v, max = 200) =>
  String(v ?? "")
    .replace(/[<>]/g, "")
    .trim()
    .slice(0, max);

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    const p = params(req);
    const parentName = clean(p.parentName, 80);
    const email = clean(p.email, 120).toLowerCase();
    const childName = clean(p.childName, 60);
    const yearGroup = clean(p.yearGroup, 30);
    const topic = clean(p.topic, 500);
    const start = DateTime.fromISO(String(p.start || ""), { zone: TZ });

    if (!parentName)
      return res.status(400).json({ error: "The parent’s name is missing." });
    if (!EMAIL.test(email))
      return res
        .status(400)
        .json({ error: "That email address doesn’t look right." });
    if (!start.isValid || start < DateTime.now().plus({ minutes: 30 })) {
      return res
        .status(400)
        .json({
          error:
            "That time isn’t available. Please choose one of the offered times.",
        });
    }
    const end = start.plus({ minutes: MINUTES });

    // Check again that the time is still free (it may have been taken meanwhile)
    const cal = calendar();
    const busy = await busyBetween(cal, start.toISO(), end.toISO());
    if (overlaps(start.toMillis(), end.toMillis(), busy)) {
      return res
        .status(409)
        .json({
          error: "That time has just been taken. Please choose another.",
        });
    }

    const about = [
      childName && `Child: ${childName}`,
      yearGroup && `Year group: ${yearGroup}`,
    ]
      .filter(Boolean)
      .join("\n");
    const { data: event } = await cal.events.insert({
      calendarId: CALENDAR_ID,
      conferenceDataVersion: 1, // needed to create the Meet link
      sendUpdates: "all", // Google emails the invitation to the parent
      requestBody: {
        summary: `DCB Admissions video call${childName ? `: ${childName}` : ""} (${parentName})`,
        description: [
          "Booked by the DCB Lion on the Compass journey page.",
          about,
          topic && `What the family would like to discuss:\n${topic}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
        start: { dateTime: start.toISO(), timeZone: TZ },
        end: { dateTime: end.toISO(), timeZone: TZ },
        attendees: [{ email, displayName: parentName }],
        conferenceData: {
          createRequest: {
            requestId: `compass-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            conferenceSolutionKey: { type: "hangoutsMeet" },
          },
        },
        reminders: { useDefault: true },
      },
    });

    const meetLink =
      event.hangoutLink ||
      event.conferenceData?.entryPoints?.find(
        (e) => e.entryPointType === "video",
      )?.uri ||
      null;

    res.status(200).json({
      booked: true,
      eventId: event.id, // lets this booking be replaced (cancelled) later
      meetLink,
      start: start.toISO(),
      label: `${start.toFormat("cccc d LLLL, h:mm a")} Beijing time`,
      minutes: MINUTES,
      invitedEmail: email,
    });
  } catch (err) {
    console.error("[book-meeting]", err);
    res.status(500).json({ error: "The meeting couldn’t be booked just now." });
  }
}
