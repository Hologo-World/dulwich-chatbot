// POST /api/journey
// Body: { year, age, interests: [labels], priorities: [labels], languages: [labels], languageName? }
//
// Builds the six journey stages from the knowledge base for one child:
// focused searches per stage (section + interests + priorities), material
// from other school sections left out, then gpt-6-luna writes each card
// from those passages only, with "why this is here", sources and a photo.
import { searchKnowledge, searchPhotos } from "./_knowledge.js";
import { cors, params } from "./_http.js";

const MODEL = process.env.OPENAI_CHAT_MODEL || "gpt-6-luna";
const EFFORT = process.env.OPENAI_CHAT_EFFORT || "low";

const STAGES = [
  [
    "now",
    "Right now",
    "what day-to-day school life and learning could look like for them now",
  ],
  [
    "joining",
    "Joining and settling in",
    "how new children settle in, make friends and get support",
  ],
  [
    "interests",
    "Developing interests",
    "specific activities, clubs and spaces for their chosen interests",
  ],
  [
    "beyond",
    "Beyond the classroom",
    "trips, residentials, service and experiences outside lessons",
  ],
  [
    "growing",
    "Growing through school",
    "how DCB helps children grow in the areas the parent chose",
  ],
  [
    "ahead",
    "Looking ahead",
    "what comes next in their school life, as possibility, never prediction",
  ],
];

const sectionOf = (year) =>
  year == null
    ? null
    : year <= 2
      ? "DUCKS"
      : year <= 6
        ? "Junior School"
        : "Senior School";

// Material clearly about another section is left out
const SECTION_WORDS = {
  DUCKS: /\b(ducks|early years|kindergarten|nursery|reception)\b/i,
  "Junior School":
    /\b(junior school|junior centre|primary|years? [3-6]\b|js\b)/i,
  "Senior School":
    /\b(senior school|key stage [345]|ks[345]|igcse|ib diploma|ibdp|a levels?|years? (?:[7-9]|1[0-3])\b|ss\b)/i,
};
function fitsSection(text, section) {
  if (!section) return true;
  const mentionsOwn = SECTION_WORDS[section].test(text);
  const mentionsOther = Object.entries(SECTION_WORDS).some(
    ([s, re]) => s !== section && re.test(text),
  );
  return mentionsOwn || !mentionsOther;
}

function queriesFor(stage, { section, interests, priorities }) {
  const S = section || "";
  const I = interests.slice(0, 3);
  switch (stage) {
    case "now":
      return [`${S} ${I.join(" ")}`, `${S} learning curriculum day`];
    case "joining":
      return [
        `${S} settling in new students`,
        `${S} house system belonging`,
        `${S} English language support EAL`,
      ];
    case "interests":
      return I.length
        ? I.map((i) => `${S} ${i} club activity`)
        : [`${S} co-curricular activities`];
    case "beyond":
      return [
        `${S} trips residential outdoor`,
        `${S} service community ${I[0] || ""}`,
      ];
    case "growing":
      return priorities.length
        ? priorities.slice(0, 3).map((p) => `${S} ${p}`)
        : [`${S} wellbeing`];
    case "ahead":
      if (section === "DUCKS")
        return ["moving up to Junior School Year 3", "Junior School learning"];
      if (section === "Junior School")
        return [
          "moving to Senior School Year 7",
          `Senior School ${I[0] || ""}`,
        ];
      return [
        `IB Diploma A Levels ${I.join(" ")}`,
        "university counselling destinations",
        "alumni student stories",
      ];
    default:
      return [];
  }
}

const cache = new Map(); // recent journeys (same choices → same cards)

async function openai(body) {
  const r = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok)
    throw new Error(data?.error?.message || `OpenAI error ${r.status}`);
  return (data.output || [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content || [])
    .map((c) => c.text || "")
    .join("");
}

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!process.env.OPENAI_API_KEY)
    return res.status(503).json({ error: "Not configured" });

  const p = params(req);
  const year = p.year == null || p.year === "" ? null : Number(p.year);
  const child = {
    year,
    age: p.age ?? null,
    section: sectionOf(year),
    interests: (Array.isArray(p.interests) ? p.interests : [])
      .map(String)
      .slice(0, 8),
    priorities: (Array.isArray(p.priorities) ? p.priorities : [])
      .map(String)
      .slice(0, 3),
    languages: (Array.isArray(p.languages) ? p.languages : [])
      .map(String)
      .slice(0, 4),
  };
  const languageName = String(p.languageName || "English").slice(0, 40);
  const key = JSON.stringify({ ...child, languageName });
  if (cache.has(key)) return res.status(200).json(cache.get(key));

  try {
    const started = Date.now();
    // 1. Passages and photos for each stage
    const passages = []; // { n, title, url, text }
    const photos = []; // { n, url, alt, page }
    const stageRefs = {};
    for (const [id] of STAGES) {
      const refs = { passages: [], photos: [] };
      for (const q of queriesFor(id, child)) {
        const found = await searchKnowledge(q, 4);
        for (const r of found.results) {
          if (
            !fitsSection(`${r.title} ${r.url || ""} ${r.text}`, child.section)
          )
            continue;
          let n = passages.findIndex((x) => x.text === r.text) + 1;
          if (!n) {
            passages.push({
              title: r.title,
              url: r.url || null,
              text: r.text.slice(0, 1200),
            });
            n = passages.length;
          }
          if (!refs.passages.includes(n) && refs.passages.length < 6)
            refs.passages.push(n);
        }
        const { photos: ph } = await searchPhotos(q, 4);
        for (const img of ph) {
          if (
            !fitsSection(
              `${img.alt} ${img.page || ""} ${img.pageTitle || ""}`,
              child.section,
            )
          )
            continue;
          let n = photos.findIndex((x) => x.url === img.url) + 1;
          if (!n) {
            photos.push({ url: img.url, alt: img.alt, page: img.page });
            n = photos.length;
          }
          if (!refs.photos.includes(n) && refs.photos.length < 4)
            refs.photos.push(n);
        }
      }
      stageRefs[id] = refs;
    }

    // 2. The cards, written from those passages only
    const brief = STAGES.map(([id, title, about]) => {
      const r = stageRefs[id];
      return `### Stage "${id}" (${title}): ${about}
Passages: ${r.passages.map((n) => `[${n}]`).join(" ") || "none"}
Photos: ${r.photos.map((n) => `{${n}} ${photos[n - 1].alt}`).join(" | ") || "none"}`;
    }).join("\n\n");

    const prompt = `You write the six stages of an "Illustrative Student Journey" at Dulwich College Beijing (DCB) for one child, for their parent.

The child: ${child.section ? `${child.section}, ` : ""}${child.year != null ? `joining ${child.year <= 0 ? "the early years" : `Year ${child.year}`}` : ""}${child.age != null ? ` (age ${child.age})` : ""}.
Interests: ${child.interests.join(", ") || "not given"}. The parent would love school to help them grow in: ${child.priorities.join(", ") || "not given"}. Languages: ${child.languages.join(", ") || "not given"}.

Rules:
- Use ONLY facts in the numbered passages. Never add facts, numbers, names, dates or programmes that aren't there.
- Make every card specific to this child: their section, year group, chosen interests and priorities. Prefer the most specific passage (a named club, space or programme) over general statements.
- Describe possibilities ("could", "might"), never predictions. Don't name staff unless a passage from "DCB verified facts" names them.
- Co-curricular activities change by block: say they "have been offered".
- Write in ${languageName}${languageName === "English" ? ", British spelling" : ""}. Warm, plain, specific.
- "why": one sentence starting "Here because" naming what the parent chose that this card answers (e.g. "Here because you chose robotics and confidence.").
- If the passages don't support a stage, set "gap": true and give "closest": one sentence of the closest relevant verified information (or null), plus "ask": a short question the parent could ask the Lion.

Return ONLY JSON: {"cards":[{"stage":"now","title":"max 6 words","summary":"max 22 words","detail":"2 short paragraphs separated by a blank line, max 90 words","why":"...","sources":[passage numbers used],"photo":photo number or null,"gap":false,"closest":null,"ask":null}, ... all six stages in order]}

${brief}

Passages:
${passages.map((x, i) => `[${i + 1}] ${x.title}\n${x.text}`).join("\n\n")}`;

    const out = await openai({
      model: MODEL,
      input: prompt,
      reasoning: { effort: EFFORT },
    });
    const json = JSON.parse(
      out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1),
    );

    const cards = (json.cards || []).map((c) => {
      const used = (c.sources || [])
        .map((n) => passages[n - 1])
        .filter(Boolean);
      const seen = new Set();
      const sources = used
        .map((x) => ({ title: x.title, url: x.url }))
        .filter((x) => {
          const k = x.url || x.title;
          return !seen.has(k) && seen.add(k);
        });
      const photo = c.photo ? photos[c.photo - 1] : null;
      return {
        stage: c.stage,
        gap: !!c.gap,
        title: c.title,
        summary: c.summary,
        detail: c.detail,
        why: c.why,
        closest: c.closest || null,
        ask: c.ask || null,
        sources,
        photo: photo
          ? { url: photo.url, alt: photo.alt, page: photo.page }
          : null,
      };
    });
    const result = {
      cards,
      section: child.section,
      ms: Date.now() - started,
      model: MODEL,
    };
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    cache.set(key, result);
    res.status(200).json(result);
  } catch (err) {
    console.error("[journey]", err);
    res
      .status(502)
      .json({ error: "The journey could not be personalised just now." });
  }
}
