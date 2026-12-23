// Nosana second opinion: open model on decentralised GPU inference.
// OpenAI-compatible: https://inference.nosana.com/v1, Bearer nos_... key.
// Set NOSANA_MODEL, or we pick the best chat model currently being served (cached 60s).
// Env is read at call time: server.mjs loads .env after its imports have evaluated.
import { extractJson, messageText, normRisk, normScore } from "./json.mjs";

export const NOSANA_DEFAULT_BASE = "https://inference.nosana.com/v1";
const CACHE_MS = 60_000;
let cache = null; // { key, base, id, at }

const NOT_CHAT = /embed|rerank|whisper|tts|stable-diffusion|sdxl|flux|clip|siglip|vit-|dinov|bge|e5-|nomic/i;
const FAMILIES = ["qwen", "llama", "mistral", "gemma", "phi", "deepseek"];
const HUGE = /\b(r1|qwq|thinking|reason)|(\d{3,})b\b|(4[0-9]|[5-9]\d)b\b/i;

// Pure: rank model ids for short JSON classification. Returns null when nothing usable.
export function chooseModel(ids) {
  const list = (ids ?? []).filter((id) => typeof id === "string" && id && !NOT_CHAT.test(id));
  if (!list.length) return null;
  const rank = (id) => {
    const s = id.toLowerCase();
    const fam = FAMILIES.findIndex((f) => s.includes(f));
    return [
      fam === -1 ? FAMILIES.length : fam,
      HUGE.test(s) ? 1 : 0,
      /instruct|chat/.test(s) ? 0 : 1,
    ];
  };
  return list
    .map((id, i) => ({ id, i, k: rank(id) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2] || a.i - b.i)[0].id;
}

export function _resetModelCache() {
  cache = null;
}

async function pickModel(key, base) {
  if (process.env.NOSANA_MODEL) return process.env.NOSANA_MODEL;
  if (cache && cache.key === key && cache.base === base && Date.now() - cache.at < CACHE_MS) return cache.id;
  const r = await fetch(`${base}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Nosana /models ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data = await r.json();
  const id = chooseModel((data?.data ?? []).map((m) => m?.id));
  if (!id) throw new Error("Nosana: no chat model currently being served, deploy one or set NOSANA_MODEL");
  cache = { key, base, id, at: Date.now() };
  return id;
}

export function normalizeNosana(v, model) {
  const o = v && typeof v === "object" ? v : {};
  const risk = normRisk(o.risk);
  return {
    ...o,
    risk,
    score: normScore(o.score, risk),
    reason: typeof o.reason === "string" ? o.reason : o.reason == null ? "" : Array.isArray(o.reason) ? o.reason.join(" ") : String(o.reason),
    source: `Nosana GPU (${model})`,
  };
}

export async function nosanaVerdict({ message, url, evidence, evidenceStatus, heuristicFlags }) {
  const key = process.env.NOSANA_API_KEY;
  if (!key) return null;
  const base = (process.env.NOSANA_BASE_URL || NOSANA_DEFAULT_BASE).replace(/\/+$/, "");
  const model = await pickModel(key, base);
  const r = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: `You are an independent second-opinion scam checker for Singapore. Given a forwarded message, its link, sandbox detonation evidence and heuristic flags, reply ONLY JSON: {"risk":"HIGH"|"MEDIUM"|"LOW","score":0-100,"reason":"one short sentence"}. Asking for OTP/password/card/NRIC on a non-official domain is HIGH. Never call a link or site "safe": for LOW, say no red flags were found. If evidenceStatus.ok is false the page was not read: say so, and never treat that as a good sign.` },
        { role: "user", content: JSON.stringify({ message, url, evidence, evidenceStatus, heuristicFlags }) },
      ],
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error(`Nosana ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data = await r.json();
  const text = messageText(data?.choices?.[0]?.message);
  return normalizeNosana(extractJson(text), model);
}
