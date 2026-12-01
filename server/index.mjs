// ─────────────────────────────────────────────────────────────
// Production server for a dedicated VM.
//   • serves the built site (dist/, from `npm run build`)
//   • runs the /api endpoints (the same files as in development)
// Runs behind a reverse proxy (nginx), which handles HTTPS. Start with `npm start`.
// Settings come from the environment (see deploy/compass.env.example).
// ─────────────────────────────────────────────────────────────
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1"; // only the proxy talks to us

process.chdir(ROOT); // the API reads voice/ and knowledge/ relative to here

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // behind the proxy

// Basic security headers
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "microphone=(self), camera=()");
  next();
});

// Uploaded documents arrive as base64 JSON: allow up to 25 MB
app.use("/api", express.json({ limit: "25mb" }));

// /api/<name> → api/<name>.js (files starting with "_" are internal)
const handlers = new Map();
async function handlerFor(name) {
  if (!handlers.has(name)) {
    const file = path.join(ROOT, "api", `${name}.js`);
    if (!fs.existsSync(file)) return null;
    handlers.set(name, (await import(file)).default);
  }
  return handlers.get(name);
}
app.all("/api/:name", async (req, res) => {
  const name = req.params.name;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
    return res.status(404).json({ error: "Not found" });
  try {
    const handler = await handlerFor(name);
    if (!handler) return res.status(404).json({ error: "Not found" });
    await handler(req, res);
  } catch (err) {
    console.error(`[api] /api/${name} failed:`, err);
    if (!res.headersSent) res.status(500).json({ error: "Server error" });
  }
});

// The site: long caching for hashed assets, none for index.html
app.use(
  "/assets",
  express.static(path.join(DIST, "assets"), {
    maxAge: "365d",
    immutable: true,
  }),
);
app.use(express.static(DIST, { index: false, maxAge: "1h" }));
app.use((req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(DIST, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Compass is running on http://${HOST}:${PORT}`);
  console.log(
    `Storage: ${process.env.DATABASE_URL ? "MySQL" : "files in data/ and knowledge/"}`,
  );
});
