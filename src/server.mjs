import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extractUrls, analyzeMessage, analyzePage, ruleVerdict } from "./analyze.mjs";
import { detonate } from "./detonate.mjs";
import { qwenVerdict } from "./qwen.mjs";
import { nosanaVerdict } from "./nosana.mjs";
import { sendToAlook } from "./alook.mjs";

// tiny .env loader (no dependency): CRLF safe, strips one pair of quotes, skips # comments,
// never overrides a value already set in process.env.
if (existsSync(".env")) for (const raw of readFileSync(".env", "utf8").split(/\r?\n/)) {
  const line = raw.trim(); if (!line || line.startsWith("#")) continue;
  const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (!m) continue;
  const v = m[2].replace(/^(["'])(.*)\1$/, "$2");
  if (!process.env[m[1]]) process.env[m[1]] = v;
}

export async function check(message) {
  const urls = extractUrls(message);
  if (!urls.length) return { error: "No link found in that message. Paste the full message including the link." };
  const url = urls[0];
  const msg = analyzeMessage(message, url);
  let detonation;
  try { detonation = await detonate(url); }
  catch (e) { detonation = { where: `Detonation failed: ${e.message}`, page: null }; }
  const page = detonation.page ? analyzePage(detonation.page) : { score: 0, flags: [] };
  const flags = [...msg.flags, ...page.flags];
  // Qwen Cloud (primary) + Nosana GPU (independent second opinion), in parallel.
  const [q, n] = await Promise.allSettled([
    qwenVerdict({ message, url, evidence: detonation.page, heuristicFlags: flags }),
    nosanaVerdict({ message, url, evidence: detonation.page, heuristicFlags: flags }),
  ]);
  let verdict = q.status === "fulfilled" ? q.value : null;
  if (q.status === "rejected") detonation.qwenError = String(q.reason?.message ?? q.reason);
  const secondOpinion = n.status === "fulfilled" ? n.value : null;
  if (n.status === "rejected") detonation.nosanaError = String(n.reason?.message ?? n.reason);
  if (!verdict) {
    const hasKey = Boolean(process.env.DASHSCOPE_API_KEY ?? process.env.QWEN_API_KEY);
    verdict = { ...ruleVerdict(msg.score, page.score, flags), source: hasKey
      ? "Rule-based fallback (Qwen Cloud call failed, not a Qwen verdict)"
      : "Rule-based fallback (no DASHSCOPE_API_KEY, not a Qwen call)" };
  }
  // Safety consensus: never let a second opinion talk us DOWN from a higher risk.
  // Unknown risk values rank as -1 so they can never raise the verdict.
  const rank = (r) => ({ LOW: 0, MEDIUM: 1, HIGH: 2 })[String(r ?? "").toUpperCase()] ?? -1;
  try {
    if (secondOpinion && rank(secondOpinion.risk) > rank(verdict.risk)) {
      const s = Number(secondOpinion.score), base = Number(verdict.score);
      verdict = { ...verdict, risk: String(secondOpinion.risk).toUpperCase(),
        score: Math.max(Number.isFinite(base) ? base : 0, Number.isFinite(s) ? s : 0),
        reasons: [...(verdict.reasons ?? []), `Nosana second opinion raised this: ${secondOpinion.reason}`] };
    }
  } catch (e) { detonation.nosanaError = detonation.nosanaError ?? `consensus skipped: ${e.message}`; }
  let alook = { sent: false, detail: "not attempted" };
  try { alook = await sendToAlook({ message, url, verdict, secondOpinion }); }
  catch (e) { alook = { sent: false, detail: e.message }; }
  const ran = {
    daytona: String(detonation.where ?? "").startsWith("Daytona"),
    qwen: String(verdict.source ?? "").startsWith("Qwen Cloud"),
    nosana: Boolean(secondOpinion),
    alook: Boolean(alook?.sent),
  };
  return { url, host: msg.host, detonatedIn: detonation.where, evidence: detonation.page,
    qwenError: detonation.qwenError ?? null, nosanaError: detonation.nosanaError ?? null,
    verdict, secondOpinion, alook, ran };
}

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
