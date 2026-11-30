// ─────────────────────────────────────────────────────────────
// Turns raw Compass events into what the dashboard shows.
// ─────────────────────────────────────────────────────────────

const DAY = 86400000;

// Question topics, so "Is there a school bus from Shunyi?" and "bus routes?"
// count together
const TOPICS = [
  ["Fees and costs", /\b(fee|fees|cost|price|tuition|discount|scholarship)/i],
  [
    "Admissions process",
    /\b(admission|apply|application|assessment|enrol|waiting list|entry)/i,
  ],
  ["Transport", /\b(bus|transport|commute|shunyi|pick.?up|drop.?off)/i],
  [
    "Mandarin and languages",
    /\b(mandarin|chinese|language|bilingual|eal|english support|new to english)/i,
  ],
  [
    "Settling in and wellbeing",
    /\b(settle|settling|wellbeing|well-being|pastoral|happy|friends|belong)/i,
  ],
  [
    "Activities and CCAs",
    /\b(after.?school|activit|cca|club|robotics|music lesson|orchestra|drama|art club)/i,
  ],
  ["Sport and swimming", /\b(sport|swim|pool|football|tennis|rugby|pe\b)/i],
  [
    "Pathways and universities",
    /\b(ib\b|a levels?|igcse|universit|pathway|career|diploma)/i,
  ],
  [
    "Class sizes and teaching",
    /\b(class size|size are the classes|teacher|ratio|curriculum)/i,
  ],
  ["Visits and campus", /\b(visit|tour|campus|facilit|air quality)/i],
  [
    "Daily life",
    /\b(lunch|food|uniform|calendar|year start|holiday|timetable)/i,
  ],
];
export function topicOf(text = "") {
  return TOPICS.find(([, re]) => re.test(text))?.[0] || "Other";
}

const count = (arr) => {
  const m = new Map();
  arr.forEach((k) => k != null && m.set(k, (m.get(k) || 0) + 1));
  return [...m.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);
};
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

export function aggregate(events, { days = 56, now = new Date() } = {}) {
  const since = now.getTime() - days * DAY;
  const ev = events.filter((e) => new Date(e.at).getTime() >= since);
  const of = (type) => ev.filter((e) => e.type === type);

  // Families: the latest journey for each child
  const latest = new Map();
  of("journey").forEach((e) => latest.set(e.props.child || e.sid, e));
  const journeys = [...latest.values()];
  const sessions = new Set(ev.map((e) => e.sid));
  const questions = of("question");
  const callsStarted = of("voice_call").filter(
    (e) => e.props.phase === "start",
  );
  const callSeconds = of("voice_call")
    .filter((e) => e.props.phase === "end")
    .map((e) => e.props.seconds || 0);
  const gaps = of("gap");
  const ctas = of("cta");
  const meetings = of("meeting_booked");

  // Weekly trend (oldest first)
  const weeks = Math.ceil(days / 7);
  const trend = Array.from({ length: weeks }, (_, i) => {
    const end = now.getTime() - (weeks - 1 - i) * 7 * DAY;
    const start = end - 7 * DAY;
    const inWeek = (e) => {
      const t = new Date(e.at).getTime();
      return t > start && t <= end;
    };
    return {
      label: new Date(end).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
      }),
      families: new Set(ev.filter(inWeek).map((e) => e.sid)).size,
      journeys: of("journey").filter(inWeek).length,
      questions: questions.filter(inWeek).length,
    };
  });

  const interests = count(journeys.flatMap((j) => j.props.interests || []));
  const priorities = count(journeys.flatMap((j) => j.props.priorities || []));
  const sections = count(journeys.map((j) => j.props.section).filter(Boolean));
  const languages = count(journeys.flatMap((j) => j.props.languages || []));

  // Interests within each school section
  const bySection = {};
  journeys.forEach((j) => {
    const s = j.props.section || "Not given";
    bySection[s] ||= { total: 0, interests: new Map() };
    bySection[s].total++;
    (j.props.interests || []).forEach((i) =>
      bySection[s].interests.set(i, (bySection[s].interests.get(i) || 0) + 1),
    );
  });

  const topics = count(questions.map((q) => topicOf(q.props.text)));
  const topQuestions = count(
    questions
      .map((q) => (q.props.text || "").trim())
      .filter((t) => t.length > 8),
  ).slice(0, 12);
  const gapTopics = (() => {
    const m = new Map();
    gaps.forEach((g) => {
      const key = String(g.props.topic || "").toLowerCase();
      if (!key) return;
      const cur = m.get(key) || {
        topic: g.props.topic,
        count: 0,
        sources: new Set(),
        last: g.at,
        question: null,
      };
      cur.count++;
      cur.sources.add(g.props.source || "journey");
      if (g.at > cur.last) cur.last = g.at;
      if (g.props.question) cur.question = g.props.question;
      m.set(key, cur);
    });
    return [...m.values()]
      .map((g) => ({ ...g, sources: [...g.sources] }))
      .sort((a, b) => b.count - a.count);
  })();

  const sessionsWith = (type) => new Set(of(type).map((e) => e.sid)).size;
  const funnel = [
    { label: "Visited Compass", value: sessions.size },
    {
      label: "Built a journey",
      value: new Set(of("journey").map((e) => e.sid)).size,
    },
    { label: "Opened a journey card", value: sessionsWith("card_view") },
    { label: "Asked the Lion", value: sessionsWith("question") },
    {
      label: "Contacted Admissions or booked",
      value: new Set([...ctas, ...meetings].map((e) => e.sid)).size,
    },
  ];

  const totals = {
    families: sessions.size,
    journeys: journeys.length,
    questions: questions.length,
    voiceCalls: callsStarted.length,
    avgCallMinutes: callSeconds.length
      ? Math.round(
          (callSeconds.reduce((a, b) => a + b, 0) / callSeconds.length / 60) *
            10,
        ) / 10
      : 0,
    meetings: meetings.length,
    ctaClicks: ctas.length,
    reports: of("report").length,
    gaps: gaps.length,
    chinese: new Set(
      of("language")
        .filter((e) => String(e.props.tag).startsWith("zh"))
        .map((e) => e.sid),
    ).size,
  };

  return {
    totals,
    trend,
    interests,
    priorities,
    sections,
    languages,
    bySection,
    topics,
    topQuestions,
    gapTopics,
    funnel,
    cards: count(of("card_view").map((e) => e.props.title)).slice(0, 8),
    ctas: count(ctas.map((e) => e.props.action)),
    reports: count(of("report").map((e) => e.props.method)),
    channels: count(
      questions.map((q) => (q.props.channel === "voice" ? "Voice" : "Typed")),
    ),
    media: { photos: of("photo_view").length, tours: of("tour_open").length },
    insights: insights({
      journeys,
      bySection,
      priorities,
      topics,
      gapTopics,
      totals,
      funnel,
      trend,
    }),
  };
}

// Plain-English findings: what the school wouldn't otherwise know
// Percentages about a handful of families would mislead, so findings need
// at least MIN_FAMILIES in the period.
export const MIN_FAMILIES = 10;
function insights({
  bySection,
  priorities,
  topics,
  gapTopics,
  totals,
  funnel,
  trend,
}) {
  const out = [];
  if (totals.families < MIN_FAMILIES) return out;
  // The strongest interest within a section
  let best = null;
  Object.entries(bySection).forEach(([section, d]) => {
    if (d.total < 8) return;
    d.interests.forEach((n, interest) => {
      const share = n / d.total;
      if (!best || share > best.share) best = { section, interest, share };
    });
  });
  if (best) {
    const where = best.section === "DUCKS" ? "DUCKS" : `the ${best.section}`;
    out.push(
      `${pct(best.share, 1)}% of families exploring ${where} chose ${best.interest}, the strongest interest in any section.`,
    );
  }
  if (priorities[0]) {
    const total = priorities.reduce((s, p) => s + p.value, 0);
    out.push(
      `${priorities[0].label} is what parents most want school to help with (${pct(priorities[0].value, total)}% of all priorities chosen).`,
    );
  }
  if (gapTopics[0]) {
    out.push(
      `Families asked about ${gapTopics[0].topic} ${gapTopics[0].count} times, and the Lion had no verified answer. Adding it would close the biggest gap.`,
    );
  }
  const fees = topics.find((t) => t.label === "Fees and costs");
  const topicTotal = topics.reduce((s, t) => s + t.value, 0);
  if (topics[0] && topics[0].label !== "Other") {
    out.push(
      `Families ask most about “${topics[0].label}” (${pct(topics[0].value, topicTotal)}% of questions)${fees && fees !== topics[0] ? `, more than about fees (${pct(fees.value, topicTotal)}%)` : ""}.`,
    );
  }
  if (totals.families) {
    out.push(
      `${pct(totals.chinese, totals.families)}% of families switched to Mandarin at some point.`,
    );
  }
  if (trend.length >= 2) {
    const a = trend.at(-2).families;
    const b = trend.at(-1).families;
    if (a)
      out.push(
        `${b} families used Compass this week, ${b >= a ? "up" : "down"} ${Math.abs(pct(b - a, a))}% on last week.`,
      );
  }
  const asked = funnel[3]?.value || 0;
  const contacted = funnel[4]?.value || 0;
  if (asked)
    out.push(
      `${pct(contacted, asked)}% of families who asked the Lion a question went on to contact Admissions or book a call.`,
    );
  return out;
}
