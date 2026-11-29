// Small helpers shared by the API endpoints (Vercel functions, and the
// local dev server in vite.config.js).

// Only our own site(s) may call these endpoints from a browser.
// ALLOWED_ORIGINS: comma-separated, e.g. https://localhost:5173,https://your-site.vercel.app
export function cors(req, res) {
  const allowed = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = req.headers.origin || "";
  if (allowed.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return true;
  }
  if (allowed.length && origin && !allowed.includes(origin)) {
    res
      .status(403)
      .json({ error: "This site is not allowed to use this endpoint." });
    return true;
  }
  return false;
}

// Parameters from the query string (GET) or a JSON body (POST)
export function params(req) {
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  return {
    ...(req.query || {}),
    ...(body && typeof body === "object" ? body : {}),
  };
}
