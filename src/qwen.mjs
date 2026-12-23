// Qwen Cloud verdict over the detonation evidence. OpenAI-compatible API.
// No key -> caller falls back to ruleVerdict() and labels it. Never fake a Qwen call.
// Env is read at call time: server.mjs loads .env after its imports have evaluated.
import { extractJson, messageText, normRisk, normScore } from "./json.mjs";

export const QWEN_DEFAULT_BASE = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1";
export const QWEN_DEFAULT_MODEL = "qwen-flash";

const SYSTEM = `You are KenaCheck, a Singapore scam-link checker for elderly users. Given a forwarded message, its link, evidence gathered by safely detonating the link in a sandbox, and heuristic flags, return ONLY JSON: {"risk":"HIGH"|"MEDIUM"|"LOW","score":0-100,"reasons":[up to 4 short plain-English reasons an elderly person would understand],"tellAhMaEn":"one short warning message to forward to a parent","tellAhMaZh":"same warning in Simplified Chinese"}. Be decisive. Asking for OTP/password/card/NRIC on a non-official domain is HIGH. Never say a link or site is "safe" (or 安全 in Chinese): for LOW risk, say no red flags were found and that the sender should still be checked. If evidenceStatus.ok is false the page was not read: say so, and never treat that as a good sign.`;

export function normalizeQwen(v, model) {
  const o = v && typeof v === "object" ? v : {};
  const risk = normRisk(o.risk);
  let reasons = o.reasons;
  if (typeof reasons === "string") reasons = reasons.trim() ? [reasons] : [];
  if (!Array.isArray(reasons)) reasons = [];
  reasons = reasons.filter((x) => x != null && String(x).trim()).map(String).slice(0, 4);
  return {
    ...o,
    risk,
    score: normScore(o.score, risk),
    reasons,
    tellAhMaEn: typeof o.tellAhMaEn === "string" ? o.tellAhMaEn : o.tellAhMaEn == null ? "" : String(o.tellAhMaEn),
    tellAhMaZh: typeof o.tellAhMaZh === "string" ? o.tellAhMaZh : o.tellAhMaZh == null ? "" : String(o.tellAhMaZh),
    source: `Qwen Cloud (${model})`,
  };
}

export async function qwenVerdict({ message, url, evidence, evidenceStatus, heuristicFlags }) {
  const key = process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY;
  if (!key) return null;
  const base = (process.env.QWEN_BASE_URL || QWEN_DEFAULT_BASE).replace(/\/+$/, "");
  const model = process.env.QWEN_MODEL || QWEN_DEFAULT_MODEL;
  const messages = [
    { role: "system", content: SYSTEM },
    { role: "user", content: JSON.stringify({ message, url, evidence, evidenceStatus, heuristicFlags }) },
  ];

  const call = (withFormat) =>
    fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages, ...(withFormat ? { response_format: { type: "json_object" } } : {}) }),
      signal: AbortSignal.timeout(20000),
    });

  let r = await call(true);
  if (!r.ok) {
    const body = await r.text();
    if (r.status === 400 || /response_format|json_object/i.test(body)) {
      r = await call(false);
      if (!r.ok) throw new Error(`Qwen Cloud ${r.status}: ${(await r.text()).slice(0, 200)}`);
    } else {
      throw new Error(`Qwen Cloud ${r.status}: ${body.slice(0, 200)}`);
    }
  }
  const data = await r.json();
  const text = messageText(data?.choices?.[0]?.message);
  return normalizeQwen(extractJson(text), model);
}
