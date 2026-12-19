import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extractUrls, analyzeMessage, analyzePage, ruleVerdict } from "./analyze.mjs";
import { detonate } from "./detonate.mjs";
import { qwenVerdict } from "./qwen.mjs";
import { nosanaVerdict } from "./nosana.mjs";
import { sendToAlook } from "./alook.mjs";

// tiny .env loader (no dependency)
if (existsSync(".env")) for (const line of readFileSync(".env", "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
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
  if (q.status === "rejected") detonation.qwenError = q.reason.message;
  const secondOpinion = n.status === "fulfilled" ? n.value : null;
  if (n.status === "rejected") detonation.nosanaError = n.reason.message;
  if (!verdict) verdict = { ...ruleVerdict(msg.score, page.score, flags), source: "Rule-based fallback (no DASHSCOPE_API_KEY — not a Qwen call)" };
  // Safety consensus: never let a second opinion talk us DOWN from a higher risk.
  const rank = { LOW: 0, MEDIUM: 1, HIGH: 2 };
  if (secondOpinion && rank[secondOpinion.risk] > rank[verdict.risk]) {
    verdict = { ...verdict, risk: secondOpinion.risk, score: Math.max(verdict.score, secondOpinion.score ?? 0),
      reasons: [...(verdict.reasons ?? []), `Nosana second opinion raised this: ${secondOpinion.reason}`] };
  }
  let alook = { sent: false, detail: "not attempted" };
  try { alook = await sendToAlook({ message, url, verdict, secondOpinion }); }
  catch (e) { alook = { sent: false, detail: e.message }; }
  return { url, host: msg.host, detonatedIn: detonation.where, evidence: detonation.page,
    qwenError: detonation.qwenError ?? null, nosanaError: detonation.nosanaError ?? null,
    verdict, secondOpinion, alook };
}

const page = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const demo = readFileSync(new URL("../public/demo-singpost.html", import.meta.url), "utf8");

createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/check") {
    let body = ""; for await (const c of req) body += c;
    res.setHeader("content-type", "application/json");
    try { return res.end(JSON.stringify(await check(String(JSON.parse(body || "{}").message ?? "")))); }
    catch (e) { return res.end(JSON.stringify({ error: String(e.message ?? e) })); }
  }
  if (req.url === "/health") {
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ ok: true, daytonaKey: Boolean(process.env.DAYTONA_API_KEY), qwenKey: Boolean(process.env.DASHSCOPE_API_KEY ?? process.env.QWEN_API_KEY), nosanaKey: Boolean(process.env.NOSANA_API_KEY), alookTrigger: Boolean(process.env.ALOOK_TRIGGER_URL) }));
  }
  res.setHeader("content-type", "text/html");
  res.end(req.url?.startsWith("/demo") ? demo : page);
}).listen(process.env.PORT ?? 3000, () => console.log("KenaCheck → http://localhost:" + (process.env.PORT ?? 3000)));
