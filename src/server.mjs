import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { loadEnv } from "./env.mjs";
import { check } from "./check.mjs";

loadEnv();

const page = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const demo = readFileSync(new URL("../public/demo-singpost.html", import.meta.url), "utf8");

createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/check") {
    res.setHeader("content-type", "application/json");
    let message;
    try {
      let body = ""; for await (const c of req) { body += c; if (body.length > 100000) throw new Error("body too large"); }
      const parsed = JSON.parse(body || "{}");
      message = String(parsed?.message ?? "");
    } catch (e) { res.statusCode = 400; return res.end(JSON.stringify({ error: `Invalid request body: ${e.message}` })); }
    try { return res.end(JSON.stringify(await check(message))); }
    catch (e) { res.statusCode = 500; return res.end(JSON.stringify({ error: String(e?.message ?? e) })); }
  }
  if (req.url === "/health") {
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ ok: true, daytonaKey: Boolean(process.env.DAYTONA_API_KEY), qwenKey: Boolean(process.env.DASHSCOPE_API_KEY ?? process.env.QWEN_API_KEY), nosanaKey: Boolean(process.env.NOSANA_API_KEY), alookTrigger: Boolean(process.env.ALOOK_TRIGGER_URL) }));
  }
  // iPhone-style app page and its home screen icon. Falls back to the classic page if the file is missing.
  const appFile = new URL("../public/app.html", import.meta.url), iconFile = new URL("../public/icon.png", import.meta.url);
  if (req.url === "/icon.png" && existsSync(iconFile)) { res.setHeader("content-type", "image/png"); return res.end(readFileSync(iconFile)); }
  res.setHeader("content-type", "text/html");
  // Design variants live beside app.html as app-<name>.html (name is letters and digits only).
  const variant = /^\/(app-[a-z0-9]+)$/.exec(req.url ?? "");
  if (variant) { const f = new URL(`../public/${variant[1]}.html`, import.meta.url); if (existsSync(f)) return res.end(readFileSync(f, "utf8")); }
  if (req.url?.startsWith("/app") && existsSync(appFile)) return res.end(readFileSync(appFile, "utf8"));
  // The labelled simulation page is served to this machine only, never through a tunnel.
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "");
  res.end(req.url?.startsWith("/demo") && local ? demo : page);
}).listen(process.env.PORT ?? 3000, () => console.log("KenaCheck at http://localhost:" + (process.env.PORT ?? 3000)));
