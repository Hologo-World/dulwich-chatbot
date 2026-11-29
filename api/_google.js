// ─────────────────────────────────────────────────────────────
// Shared Google Calendar setup for the meeting tools.
// Vercel serverless functions (any file in /api becomes an endpoint).
//
// Environment variables (Vercel → Settings → Environment Variables):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
//     OAuth credentials of the Admissions Google account
//     (get the refresh token once with scripts/google-auth.mjs)
//   CALENDAR_ID           Admissions calendar (default "primary")
//   MEETING_TIMEZONE      default "Asia/Shanghai" (Beijing)
//   MEETING_MINUTES       default 30
//   MEETING_HOURS         default "9-16" (start of first to end of last slot)
//   MEETING_DAYS          default "1-5" (Monday to Friday)
//   ALLOWED_ORIGINS       comma-separated, e.g. https://your-site.vercel.app
// ─────────────────────────────────────────────────────────────
import { google } from "googleapis";

export const TZ = process.env.MEETING_TIMEZONE || "Asia/Shanghai";
export const MINUTES = Number(process.env.MEETING_MINUTES || 30);
export const CALENDAR_ID = process.env.CALENDAR_ID || "primary";
const [OPEN, CLOSE] = (process.env.MEETING_HOURS || "9-16")
  .split("-")
  .map(Number);
const [FIRST_DAY, LAST_DAY] = (process.env.MEETING_DAYS || "1-5")
  .split("-")
  .map(Number);
export const HOURS = {
  open: OPEN,
  close: CLOSE,
  firstDay: FIRST_DAY,
  lastDay: LAST_DAY,
};

export function calendar() {
  const auth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
  );
  auth.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  return google.calendar({ version: "v3", auth });
}

export { cors, params } from "./_http.js";

// Busy periods on the Admissions calendar between two times
export async function busyBetween(cal, startISO, endISO) {
  const { data } = await cal.freebusy.query({
    requestBody: {
      timeMin: startISO,
      timeMax: endISO,
      timeZone: TZ,
      items: [{ id: CALENDAR_ID }],
    },
  });
  return (data.calendars?.[CALENDAR_ID]?.busy || []).map((b) => ({
    start: new Date(b.start).getTime(),
    end: new Date(b.end).getTime(),
  }));
}

export const overlaps = (start, end, busy) =>
  busy.some((b) => start < b.end && end > b.start);
