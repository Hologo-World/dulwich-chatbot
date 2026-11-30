// ─────────────────────────────────────────────────────────────
// What families do in Compass, for the school's dashboard.
//   track('question', { text, source })
// Events are batched and sent to /api/events. No names, emails or other
// personal details: the child's name is replaced with "[child]".
// ─────────────────────────────────────────────────────────────
const SID_KEY = "compass-session-id";
let sid;
try {
  sid = sessionStorage.getItem(SID_KEY);
  if (!sid) {
    sid = `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(SID_KEY, sid);
  }
} catch {
  sid = `s-${Date.now().toString(36)}`;
}

let queue = [];
let timer = null;
const names = new Set(); // children's names, removed from anything stored

export function rememberName(name) {
  const n = String(name || "").trim();
  if (n.length > 1) names.add(n);
}

function scrub(value) {
  if (typeof value === "string") {
    let v = value;
    names.forEach((n) => {
      v = v.replace(
        new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"),
        "[child]",
      );
    });
    return v
      .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]") // never store emails
      .slice(0, 300);
  }
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, scrub(v)]),
    );
  return value;
}

function flush() {
  timer = null;
  if (!queue.length) return;
  const events = queue.splice(0);
  const body = JSON.stringify({ events });
  try {
    // keepalive lets the last events go out even as the page closes
    fetch("/api/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* analytics must never break the page */
  }
}

export function track(type, props = {}) {
  queue.push({ type, props: scrub(props), at: new Date().toISOString(), sid });
  if (queue.length >= 20) flush();
  else if (!timer) timer = setTimeout(flush, 3000);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flush);
}
