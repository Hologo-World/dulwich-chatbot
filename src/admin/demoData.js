// ─────────────────────────────────────────────────────────────
// Demo data for the dashboard: eight weeks of plausible Compass activity,
// generated the same way every time. Shown with a clear "Demo data" label
// and mixed with real events, so the dashboard looks lived-in for demos.
// ─────────────────────────────────────────────────────────────
function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pickW = (r, items) => {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [v, w] of items) if ((x -= w) <= 0) return v;
  return items[0][0];
};

const SECTIONS = [
  ["DUCKS", 3],
  ["Junior School", 4],
  ["Senior School", 3],
];
const INTERESTS = {
  DUCKS: [
    ["Outdoors and trips", 5],
    ["Arts", 5],
    ["Music", 4],
    ["Sport", 4],
    ["Swimming", 4],
    ["Languages", 4],
    ["Visual art", 3],
  ],
  "Junior School": [
    ["Sport", 6],
    ["Swimming", 5],
    ["Computing and technology", 5],
    ["Robotics", 4],
    ["Coding", 3],
    ["Arts", 4],
    ["Music", 4],
    ["Drama", 3],
    ["Football", 4],
    ["Maths", 3],
  ],
  "Senior School": [
    ["Computing and technology", 5],
    ["Academics", 6],
    ["Future pathways", 6],
    ["Debate and public speaking", 3],
    ["Music", 3],
    ["Drama", 3],
    ["Sport", 5],
    ["Football", 3],
    ["Game design", 2],
    ["Reading and writing", 2],
  ],
};
const PRIORITIES = {
  DUCKS: [
    ["Confidence", 5],
    ["Belonging", 5],
    ["Independence", 4],
    ["Creativity", 3],
    ["Communication", 4],
  ],
  "Junior School": [
    ["Confidence", 6],
    ["Independence", 4],
    ["Creativity", 4],
    ["Leadership", 3],
    ["Communication", 3],
    ["Belonging", 3],
  ],
  "Senior School": [
    ["Academic challenge", 6],
    ["Leadership", 5],
    ["Independence", 4],
    ["Confidence", 3],
    ["Wellbeing", 3],
  ],
};
const YEARS = {
  DUCKS: [-1, 0, 1, 2],
  "Junior School": [3, 4, 5, 6],
  "Senior School": [7, 8, 9, 10, 11, 12],
};
const QUESTIONS = [
  ["How does the admissions process work?", 9],
  ["What are the school fees?", 8],
  ["Is there a school bus from Shunyi?", 6],
  ["How is Mandarin taught for non-native speakers?", 7],
  ["What size are the classes?", 5],
  ["Is there a swimming pool?", 5],
  ["What after-school activities are there?", 7],
  ["How do you support children new to English?", 5],
  ["What do children eat for lunch?", 3],
  ["When does the school year start?", 4],
  ["Can we visit the campus?", 6],
  ["What is the difference between IB and A Levels?", 5],
  ["Which universities do students go to?", 5],
  ["How do you help children settle in?", 6],
  ["Is there a robotics club?", 4],
  ["What music lessons can my child take?", 4],
  ["How is the air quality managed?", 3],
  ["Do you offer sibling discounts?", 3],
  ["What uniform do they wear?", 2],
];
const GAPS = [
  ["school bus routes", 14, "chat"],
  ["sibling discounts", 9, "chat"],
  ["the lunch menu", 7, "voice"],
  ["class sizes in Year 3", 6, "chat"],
  ["Volleyball", 6, "journey"],
  ["after-school care for DUCKS", 5, "voice"],
  ["uniform costs", 4, "chat"],
  ["the exact size of the campus", 3, "voice"],
];
const CARDS = [
  ["now-sport", "now", "Sport and PE"],
  ["now-coding", "now", "Coding and computing"],
  ["now-music", "now", "Music at DCB"],
  ["joining-junior", "joining", "Settling into Junior School"],
  ["joining-ducks", "joining", "Settling into DUCKS"],
  ["interests-cca", "interests", "Over 150 co-curricular activities"],
  ["beyond-trips", "beyond", "Trips and residentials"],
  ["growing-leadership", "growing", "Student leadership"],
  ["ahead-pathways", "ahead", "IGCSE, then IB Diploma or A Levels"],
  ["ahead-ucc", "ahead", "University and careers counselling"],
];

export function demoEvents(now = new Date()) {
  const r = rng(20261202);
  const events = [];
  const DAYS = 56;
  for (let d = DAYS; d >= 0; d--) {
    // growth over time, quieter weekends
    const day = new Date(now.getTime() - d * 86400000);
    const weekend = day.getDay() === 0 || day.getDay() === 6;
    const sessions = Math.round(
      (6 + (DAYS - d) * 0.22) * (weekend ? 0.7 : 1) * (0.8 + r() * 0.4),
    );
    for (let s = 0; s < sessions; s++) {
      const sid = `demo-${d}-${s}`;
      const at = (min) =>
        new Date(
          day.getTime() + (9 * 60 + Math.floor(r() * 600) + min) * 60000,
        ).toISOString();
      const ev = (type, props, min = 0) =>
        events.push({ type, props, at: at(min), sid, demo: true });
      const section = pickW(r, SECTIONS);
      const chinese = r() < 0.24;
      if (r() < 0.68) {
        const n = 1 + Math.floor(r() * 3);
        const interests = [
          ...new Set(
            Array.from({ length: n }, () => pickW(r, INTERESTS[section])),
          ),
        ];
        const priorities = [
          ...new Set(
            Array.from({ length: 1 + Math.floor(r() * 2) }, () =>
              pickW(r, PRIORITIES[section]),
            ),
          ),
        ];
        const years = YEARS[section];
        ev("journey", {
          section,
          year: years[Math.floor(r() * years.length)],
          interests,
          priorities,
          languages: chinese ? ["Mandarin", "English"] : ["English"],
          gaps: r() < 0.12 ? ["interests"] : [],
          child: `${sid}-c1`,
        });
        for (let c = 0; c < 1 + Math.floor(r() * 3); c++) {
          const [id, stage, title] = CARDS[Math.floor(r() * CARDS.length)];
          ev("card_view", { id, stage, title }, 2 + c);
        }
      }
      if (chinese) ev("language", { tag: "zh", name: "中文" }, 1);
      const asks = r() < 0.75 ? 1 + Math.floor(r() * 3) : 0;
      for (let q = 0; q < asks; q++) {
        const voice = r() < 0.3;
        ev(
          "question",
          {
            text: pickW(r, QUESTIONS),
            source: voice ? "voice call" : "chat",
            channel: voice ? "voice" : "text",
          },
          4 + q,
        );
      }
      if (r() < 0.22) {
        ev("voice_call", { phase: "start" }, 3);
        ev(
          "voice_call",
          {
            phase: "end",
            seconds: 60 + Math.floor(r() * 360),
            reason: "ended",
          },
          9,
        );
      }
      if (r() < 0.18) ev("tour_open", { title: "DCB virtual campus tour" }, 5);
      if (r() < 0.25)
        ev("photo_view", { title: "Students in the SE21 lab" }, 5);
      if (r() < 0.14)
        ev(
          "cta",
          { action: r() < 0.55 ? "Arrange a visit" : "Speak to Admissions" },
          12,
        );
      if (r() < 0.06)
        ev("meeting_booked", { when: "Admissions video call" }, 14);
      if (r() < 0.09)
        ev(
          "report",
          {
            method: pickW(r, [
              ["share", 3],
              ["pdf", 2],
              ["email", 2],
              ["copy", 1],
            ]),
          },
          15,
        );
    }
  }
  // knowledge gaps spread over the period
  GAPS.forEach(([topic, count, source]) => {
    for (let i = 0; i < count; i++) {
      const at = new Date(
        now.getTime() - Math.floor(r() * DAYS) * 86400000,
      ).toISOString();
      events.push({
        type: "gap",
        props: { topic, source, question: null },
        at,
        sid: `demo-gap-${topic}-${i}`,
        demo: true,
      });
    }
  });
  return events;
}
