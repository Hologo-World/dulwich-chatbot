// ─────────────────────────────────────────────────────────────
// DCB knowledge for the voice agent's search_dcb_knowledge tool.
//
// Modes, picked automatically:
//   1. INDEX (preferred): knowledge/index.json, built from Akema's documents
//      (knowledge/sources/) and DCB's pages:  npm run build:knowledge
//   2. LIVE  (fallback): no index, so the matching DCB pages are fetched
//      from beijing.dulwich.org at question time and cached.
//
// The page list comes from voice/persona.md ("Title: https://…" lines),
// so there's one list of verified pages for the persona and the search.
// ─────────────────────────────────────────────────────────────
import fs from "node:fs";
import path from "node:path";
import { db, ensureSchema, getMeta, useMySQL } from "./_db.js";

const ROOT = process.cwd();
const PERSONA_FILE = path.join(ROOT, "voice", "persona.md");
const INDEX_FILE = path.join(ROOT, "knowledge", "index.json");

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

// DCB's site serves many photos through a resizing address
// (/_next/image?url=<original>&w=1920). Use the original image instead:
// the resizing address can fail when loaded from another site.
export function cleanImageUrl(url, base = "https://beijing.dulwich.org") {
  try {
    const u = new URL(url, base);
    if (u.pathname.startsWith("/_next/image") && u.searchParams.get("url")) {
      return new URL(u.searchParams.get("url"), u.origin).href;
    }
    return u.href;
  } catch {
    return url;
  }
}

// Photos on a page, with their descriptions (logos and icons skipped)
export function pageImages(html, pageUrl) {
  const out = [];
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = (tag.match(/\s(?:data-src|src)="([^"]+)"/i) || [])[1];
    const alt = ((tag.match(/\salt="([^"]*)"/i) || [])[1] || "")
      .replace(/&[a-z#0-9]+;/gi, (e) => ENTITIES[e] ?? " ")
      .trim();
    if (!src || alt.length < 8) continue;
    if (/\.svg(\?|$)|logo|icon|sprite|placeholder/i.test(src + " " + alt))
      continue;
    try {
      const url = cleanImageUrl(new URL(src, pageUrl).href);
      if (!out.some((i) => i.url === url)) out.push({ url, alt });
    } catch {
      /* not a usable address */
    }
  }
  return out;
}

// Text and photos of a page
export async function fetchPageFull(url, timeoutMs = 8000) {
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
    const html = await res.text();
    return { text: pageText(html), images: pageImages(html, url) };
  } finally {
    clearTimeout(t);
  }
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
    .filter((w) => !STOP.has(w) && (w.length > 1 || /\d/.test(w)))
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

// ── Local index (re-read when it changes) ──
// MySQL: passages are kept in memory and reloaded when the knowledge's
// "updated" marker changes (checked at most every 20 seconds).
let dbCache = {
  chunks: null,
  images: null,
  chunksMark: null,
  imagesMark: null,
  checked: 0,
};
async function refreshFromDb() {
  if (Date.now() - dbCache.checked < 20000 && dbCache.chunks) return;
  dbCache.checked = Date.now();
  await ensureSchema();
  const [cm, im] = await Promise.all([
    getMeta("knowledge_updated"),
    getMeta("images_updated"),
  ]);
  if (!dbCache.chunks || cm !== dbCache.chunksMark) {
    const [rows] = await db().query(
      "SELECT source, title, url, part, text FROM knowledge_chunks",
    );
    dbCache.chunks = rows;
    dbCache.chunksMark = cm;
  }
  if (!dbCache.images || im !== dbCache.imagesMark) {
    const [rows] = await db().query(
      "SELECT url, alt, page, page_title AS pageTitle FROM knowledge_images",
    );
    dbCache.images = rows;
    dbCache.imagesMark = im;
  }
}
export function forgetKnowledgeCache() {
  dbCache.checked = 0;
}

export async function loadChunks() {
  if (useMySQL()) {
    await refreshFromDb();
    return dbCache.chunks.length ? dbCache.chunks : null;
  }
  return localChunks();
}

let indexCache = null;
let indexMtime = 0;
export function localChunks() {
  if (!fs.existsSync(INDEX_FILE)) return null;
  const mtime = fs.statSync(INDEX_FILE).mtimeMs;
  if (!indexCache || mtime !== indexMtime) {
    indexCache = JSON.parse(fs.readFileSync(INDEX_FILE, "utf8")).chunks || [];
    indexMtime = mtime;
  }
  return indexCache;
}

// ── Live cache (per server instance) ──
const liveCache = new Map(); // url → { text, at }
const LIVE_TTL = 30 * 60 * 1000;

export async function searchKnowledge(query, limit = 3) {
  const ts = terms(query);
  if (!ts.length) return { mode: "none", results: [] };

  const chunks = await loadChunks();
  if (chunks) {
    const ranked = chunks
      .map((c) => {
        const head = `${c.title} ${c.url || ""}`.toLowerCase();
        const body = c.text.toLowerCase();
        let score = ts.reduce(
          (sum, t) =>
            sum + countIn(head, t) * 4 + Math.min(countIn(body, t), 6),
          0,
        );
        // passages that mention several of the terms rank higher
        score *= 1 + ts.filter((t) => body.includes(t)).length / ts.length;
        // DCB's signed-off facts outrank everything; older material ranks lower
        const src = `${c.source || ""} ${c.title}`.toLowerCase();
        if (src.includes("verified facts") || src.includes("verified-facts"))
          score *= 3;
        else if (/magazine|2023|2024|draft/.test(src)) score *= 0.6;
        return { c, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score);
    // drop passages much weaker than the best match
    const top = ranked[0]?.score || 0;
    const strong = ranked.filter((r) => r.score >= top * 0.35);
    // the best passages, at most two from the same document
    const picked = [];
    const perDoc = {};
    for (const { c } of strong) {
      const doc = c.url || c.title;
      if ((perDoc[doc] || 0) >= 2) continue;
      perDoc[doc] = (perDoc[doc] || 0) + 1;
      picked.push(c);
      if (picked.length >= limit + 1) break;
    }
    return {
      mode: "index",
      results: picked.map((c) => ({
        title: c.title,
        url: c.url,
        source: c.source,
        text: c.text,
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

// ── Photos (knowledge/images.json, built with the index) ──
const IMAGES_FILE = path.join(ROOT, "knowledge", "images.json");
let imagesCache = null;
let imagesMtime = 0;
async function loadImages() {
  if (useMySQL()) {
    await refreshFromDb();
    return dbCache.images;
  }
  return localImages();
}
function localImages() {
  if (!fs.existsSync(IMAGES_FILE)) return [];
  const mtime = fs.statSync(IMAGES_FILE).mtimeMs;
  if (!imagesCache || mtime !== imagesMtime) {
    imagesCache = JSON.parse(fs.readFileSync(IMAGES_FILE, "utf8")).images || [];
    imagesMtime = mtime;
  }
  return imagesCache;
}

// Questions about seeing the campus also get the virtual tour
const TOUR_WORDS =
  /\b(?:campus|facilit\w*|tour|grounds|pool|library|libraries|theatres?|classrooms?|outdoor|playgrounds?|sports? (?:hall|dome|fields?)|buildings?)\b/i;

// pageUrl (optional): photos on that DCB page count as relevant too
export async function searchPhotos(query, limit = 4, pageUrl = null) {
  const ts = terms(query);
  const ranked = (await loadImages())
    .map((img) => {
      const alt = img.alt.toLowerCase();
      const page = `${img.pageTitle || ""}`.toLowerCase();
      const onPage = !!pageUrl && img.page === pageUrl;
      // the description matters most; the page it's on helps a little
      let score = ts.reduce(
        (sum, t) => sum + countIn(alt, t) * 3 + Math.min(countIn(page, t), 1),
        0,
      );
      if (onPage) score += 4;
      return {
        img,
        score,
        relevant: onPage || ts.some((t) => alt.includes(t)),
      };
    })
    .filter((r) => r.score > 0 && r.relevant) // the photo itself must show the topic
    .sort((a, b) => b.score - a.score);
  return {
    // photos stored before cleanImageUrl existed are fixed here too
    photos: ranked
      .slice(0, limit)
      .map(({ img }) => ({ ...img, url: cleanImageUrl(img.url) })),
    tour: TOUR_WORDS.test(query),
  };
}
