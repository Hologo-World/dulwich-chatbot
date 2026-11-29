import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { defineConfig, loadEnv } from "vite";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Runs the /api endpoints (the same files Vercel deploys) inside the Vite dev
// server, so the voice session, knowledge search and meeting tools all work
// locally with `npm run dev`.
function devApi() {
  return {
    name: "compass-dev-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();
        const url = new URL(req.url, "https://localhost");
        const name = url.pathname.replace(/^\/api\//, "").replace(/\/$/, "");
        const file = path.join(ROOT, "api", `${name}.js`);
        if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(file)) {
          res.statusCode = 404;
          return res.end(JSON.stringify({ error: "Not found" }));
        }
        // Make Node's request/response look like Vercel's
        let raw = "";
        for await (const chunk of req) raw += chunk;
        req.query = Object.fromEntries(url.searchParams);
        try {
          req.body =
            raw && (req.headers["content-type"] || "").includes("json")
              ? JSON.parse(raw)
              : raw;
        } catch {
          req.body = {};
        }
        res.status = (code) => {
          res.statusCode = code;
          return res;
        };
        res.json = (obj) => {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(obj));
        };
        try {
          const mod = await server.ssrLoadModule(file);
          await mod.default(req, res);
        } catch (err) {
          console.error(`[dev api] /api/${name} failed:`, err);
          if (!res.headersSent) res.status(500).json({ error: "Server error" });
        }
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // Server-side secrets (OPENAI_API_KEY, Google…) for the dev API.
  // Only VITE_* variables ever reach the browser.
  const env = loadEnv(mode, ROOT, "");
  for (const [k, v] of Object.entries(env))
    if (!(k in process.env)) process.env[k] = v;

  const keyPath = "./certs/localhost-key.pem";
  const certPath = "./certs/localhost.pem";
  const useLocalHttps =
    command === "serve" && fs.existsSync(keyPath) && fs.existsSync(certPath);

  return {
    plugins: [react(), devApi()],
    server: useLocalHttps
      ? {
          host: "localhost",
          port: 5173,
          https: {
            key: fs.readFileSync(keyPath),
            cert: fs.readFileSync(certPath),
          },
        }
      : undefined,
  };
});
