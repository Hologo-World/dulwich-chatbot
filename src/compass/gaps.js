// ─────────────────────────────────────────────────────────────
// Knowledge gaps: things families wanted that DCB's verified
// information doesn't cover yet. Two sources:
//   • the journey (e.g. Volleyball, which no verified page mentions)
//   • the Lion saying "I don't have verified DCB information about X"
//     in the chat or a voice call
// For the PoC the list lives in this browser's localStorage (open the
// journey with #gaps to see it). In the full build, POST these to a
// backend so DCB sees one shared list.
// ─────────────────────────────────────────────────────────────
import { track } from "../analytics/track";

const KEY = "compass-gaps";

export function readGaps() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || [];
  } catch {
    return [];
  }
}

// context: { source: 'journey' | 'chat' | 'voice', question, child, year, shared }
export function logGap(topic, context = {}) {
  const clean = String(topic).trim();
  if (!clean) return;
  const gaps = readGaps();
  const key = clean.toLowerCase();
  const existing = gaps.find((g) => g.topic.toLowerCase() === key);
  const now = new Date().toISOString();
  const source = context.source || "journey";
  if (existing) {
    existing.count += 1;
    existing.last = now;
    existing.context = context;
    existing.sources = [...new Set([...(existing.sources || []), source])];
  } else {
    gaps.push({
      topic: clean,
      context,
      count: 1,
      last: now,
      sources: [source],
    });
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(gaps));
  } catch {
    /* storage unavailable */
  }
  console.info("[compass] knowledge gap:", clean, context);
  track("gap", { topic: clean, source, question: context.question || null });
}

// Finds what the Lion said it doesn't have verified information about.
//   "I don't have verified DCB information about the exact size of the campus yet."
//   "I don't have verified fee information yet."
const GAP_PATTERNS = [
  /\bI\s+(?:do\s+not|don['’]t)\s+(?:yet\s+)?have\s+(?:any\s+)?verified\s+(?:DCB\s+)?information\s+(?:about|on|regarding|for|confirming|showing|that confirms|on whether|whether)\s+([^.!?\n]+)/gi,
  /\bI\s+(?:do\s+not|don['’]t)\s+(?:yet\s+)?have\s+(?:any\s+)?verified\s+(?!DCB\s+information)(?:DCB\s+)?([a-z][a-z ,'’-]{2,40}?\s+information)\b(?!\s+(?:about|on|regarding|for)\b)/gi,
];

export function findGapTopics(text = "") {
  const topics = [];
  const plain = String(text).replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  GAP_PATTERNS.forEach((re) => {
    for (const m of plain.matchAll(re)) {
      const topic = m[1]
        .replace(/\s+(?:just\s+)?yet\b.*$/i, "") // "...the campus yet" → "...the campus"
        .replace(/[,;:]\s*(?:but|so|and)\b.*$/i, "") // drop what follows a comma + but/so/and
        .replace(/\s+/g, " ")
        .trim();
      // "about that" / "about this" say nothing useful about what's missing
      const vague =
        /^(?:that|this|it|those|these|them|any of that|that yet)$/i.test(topic);
      if (
        !vague &&
        topic.length >= 3 &&
        !topics.some((t) => t.toLowerCase() === topic.toLowerCase())
      ) {
        topics.push(topic);
      }
    }
  });
  return topics;
}
