// GET /api/meeting-slots?days=7
// The next free video-call times with Admissions, for the Lion to offer.
import { DateTime } from "luxon";
import {
  HOURS,
  MINUTES,
  TZ,
  busyBetween,
  calendar,
  cors,
  overlaps,
  params,
} from "./_google.js";

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    const days = Math.min(14, Math.max(1, Number(params(req).days) || 7));
    const now = DateTime.now().setZone(TZ);
    const from = now.plus({ hours: 2 }); // at least two hours' notice
    const until = now.plus({ days }).endOf("day");

    const cal = calendar();
    const busy = await busyBetween(cal, from.toISO(), until.toISO());

    const slots = [];
    for (
      let day = from.startOf("day");
      day <= until && slots.length < 6;
      day = day.plus({ days: 1 })
    ) {
      if (day.weekday < HOURS.firstDay || day.weekday > HOURS.lastDay) continue;
      for (
        let t = day.set({ hour: HOURS.open });
        t.plus({ minutes: MINUTES }) <= day.set({ hour: HOURS.close });
        t = t.plus({ minutes: MINUTES })
      ) {
        if (t < from) continue;
        const end = t.plus({ minutes: MINUTES });
        if (overlaps(t.toMillis(), end.toMillis(), busy)) continue;
        slots.push({
          start: t.toISO(),
          label: `${t.toFormat("cccc d LLLL, h:mm a")} Beijing time`,
        });
        if (slots.length >= 6) break;
        // Spread the offer out: at most two times per day
        if (slots.filter((s) => s.start.startsWith(t.toISODate())).length >= 2)
          break;
      }
    }
    res.status(200).json({ timezone: TZ, minutes: MINUTES, slots });
  } catch (err) {
    console.error("[meeting-slots]", err);
    res.status(500).json({ error: "Could not read the Admissions calendar." });
  }
}
