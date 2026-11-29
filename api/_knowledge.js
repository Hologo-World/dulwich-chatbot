// ─────────────────────────────────────────────────────────────
// DCB knowledge for the voice agent's search_dcb_knowledge tool.
//
// Two modes, picked automatically:
//   1. LOCAL  (fast, preferred): knowledge/dcb-pages.json exists.
//      Build it with:  npm run build:knowledge
//   2. LIVE   (fallback): no local file, so the matching DCB pages are
//      fetched from beijing.dulwich.org at question time and cached.
//
// The page list comes from voice/persona.md ("Title: https://…" lines),
// so there's one list of verified pages for the persona and the search.
// ─────────────────────────────────────────────────────────────
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const PERSONA_FILE = path.join(ROOT, "voice", "persona.md");
const LOCAL_FILE = path.join(ROOT, "knowledge", "dcb-pages.json");

export function readPersona() {
  return fs.readFileSync(PERSONA_FILE, "utf8");
}

// "- Holistic Education: Physical Education (Sports): https://…" → { title, url }
export function verifiedPages() {
  const pages = [];
  for (const line of readPersona().split("\n")) {
    const m = line.match(
      /^-\s+(.+?):\s+(https:\/\/beijing\.dulwich\.org\S*)\s*$/,
    );
    if (m) pages.push({ title: m[1].trim(), url: m[2].trim() });
  }
  return pages;
}

// ── Text from a DCB page (image alt text included: DCB puts facts there) ──
const ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
  "&rsquo;": "’",
  "&lsquo;": "‘",
  "&ldquo;": "“",
  "&rdquo;": "”",
  "&ndash;": "–",
  "&mdash;": "—",
};
export function pageText(html) {
  const alts = [...html.matchAll(/<img[^>]+alt="([^"]{12,})"/gi)].map(
    (m) => m[1],
  );
  const text = html
    .replace(
      /<(script|style|noscript|svg|header|footer|nav|form)[\s\S]*?<\/\1>/gi,
      " ",
    )
    .replace(/<br\s*\/?>|<\/(p|li|h[1-6]|div|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, (e) => ENTITIES[e] ?? " ");
  const lines = [...text.split("\n"), ...alts]
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 25); // menus and buttons are short
  return [...new Set(lines)].join("\n");
}

export async function fetchPage(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": "CompassPoC/1.0 (DCB knowledge reader)",
        Accept: "text/html",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return pageText(await res.text());
  } finally {
    clearTimeout(t);
  }
}

// ── Scoring ──
const STOP = new Set(
  "a an the and or of to in on at for with is are be do does what how when where who which can could my our your their his her it this that about tell me more at dcb dulwich college beijing school".split(
    " ",
  ),
);
const SYNONYMS = {
  sport: ["sports", "pe", "physical"],
  sports: ["sport", "pe"],
  swimming: ["swim", "pool", "sports"],
  football: ["soccer", "sports"],
  music: ["arts", "performing", "orchestra", "choir"],
  art: ["arts", "visual"],
  drama: ["theatre", "performing", "arts"],
  coding: ["stem", "se21", "technology", "robotics"],
  robotics: ["stem", "se21"],
  chinese: ["mandarin"],
  mandarin: ["chinese", "language"],
  fees: ["fee", "apply", "admissions"],
  apply: ["admissions", "application"],
  visit: ["tour", "visit"],
  trips: ["beyond", "classroom"],
  leadership: ["leading", "leader"],
  ib: ["ibdp", "diploma"],
  university: ["matriculation", "careers", "counselling"],
  wellbeing: ["pastoral", "support"],
  campus: ["facilities", "environment"],
  air: ["quality"],
  early: ["ducks"],
  nursery: ["ducks"],
};
export function terms(query) {
  const base =
    String(query)
      .toLowerCase()
      .match(/[a-z0-9]+/g) || [];
  const out = new Set();
  base
    .filter((w) => !STOP.has(w))
    .forEach((w) => {
      out.add(w);
      (SYNONYMS[w] || []).forEach((s) => out.add(s));
    });
  return [...out];
}
const countIn = (hay, t) =>
  (hay.match(new RegExp(`\\b${t}`, "g")) || []).length;

// The passage of a page that best matches the terms
export function bestPassage(text, ts, max = 1400) {
  const paras = text.split("\n");
  let best = 0;
  let bestScore = -1;
  paras.forEach((p, i) => {
    const window = paras
      .slice(i, i + 4)
      .join(" ")
      .toLowerCase();
    const score = ts.reduce((s, t) => s + countIn(window, t), 0);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  let out = "";
  for (let i = best; i < paras.length && out.length < max; i++)
    out += paras[i] + "\n";
  return out.slice(0, max).trim();
}

// ── Local index ──
let localCache = null;
export function localPages() {
  if (localCache) return localCache;
  if (!fs.existsSync(LOCAL_FILE)) return null;
  localCache = JSON.parse(fs.readFileSync(LOCAL_FILE, "utf8")).pages || [];
  return localCache;
}

// ── Live cache (per server instance) ──
const liveCache = new Map(); // url → { text, at }
const LIVE_TTL = 30 * 60 * 1000;

export async function searchKnowledge(query, limit = 3) {
  const ts = terms(query);
  if (!ts.length) return { mode: "none", results: [] };

  const local = localPages();
  if (local) {
    const ranked = local
      .map((p) => {
        const head = `${p.title} ${p.url}`.toLowerCase();
        const body = p.text.toLowerCase();
        const score = ts.reduce(
          (s, t) => s + countIn(head, t) * 6 + Math.min(countIn(body, t), 8),
          0,
        );
        return { p, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    return {
      mode: "local",
      results: ranked.map(({ p }) => ({
        title: p.title,
        url: p.url,
        text: bestPassage(p.text, ts),
      })),
    };
  }

  // LIVE: pick pages by their titles and addresses, then read them now
  const candidates = verifiedPages()
    .map((p) => {
      const head = `${p.title} ${p.url}`.toLowerCase();
      return { p, score: ts.reduce((s, t) => s + countIn(head, t), 0) };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(limit, 2));

  const results = [];
  for (const { p } of candidates) {
    try {
      let cached = liveCache.get(p.url);
      if (!cached || Date.now() - cached.at > LIVE_TTL) {
        cached = { text: await fetchPage(p.url), at: Date.now() };
        liveCache.set(p.url, cached);
      }
      results.push({
        title: p.title,
        url: p.url,
        text: bestPassage(cached.text, ts),
      });
    } catch (err) {
      console.warn("[dcb-search] could not read", p.url, err.message);
    }
  }
  return { mode: "live", results };
}
