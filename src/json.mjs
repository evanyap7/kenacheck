// Tolerant JSON extraction for LLM replies: reasoning blocks, code fences, chatter around the object.

export function extractJson(text) {
  const raw = String(text ?? "");
  let s = raw.replace(/<think>[\s\S]*?(<\/think>|$)/gi, "").trim();
  s = s.replace(/^```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
  try {
    return JSON.parse(s);
  } catch {}
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a !== -1 && b > a) {
    try {
      return JSON.parse(s.slice(a, b + 1));
    } catch {}
  }
  throw new Error(`Model reply was not valid JSON: ${raw.slice(0, 120)}`);
}

// OpenAI-compatible message -> text. Handles string content, content-part arrays,
// and reasoning models that leave content empty but fill reasoning_content.
export function messageText(message) {
  const c = message?.content;
  let text = "";
  if (typeof c === "string") text = c;
  else if (Array.isArray(c)) text = c.map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("");
  if (!text.trim() && typeof message?.reasoning_content === "string") text = message.reasoning_content;
  return text;
}

const RISKS = new Set(["HIGH", "MEDIUM", "LOW"]);
const DEFAULT_SCORE = { HIGH: 85, MEDIUM: 50, LOW: 10 };

export function normRisk(v) {
  const r = String(v ?? "").trim().toUpperCase();
  return RISKS.has(r) ? r : "MEDIUM";
}

export function normScore(v, risk) {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  if (!Number.isFinite(n)) return DEFAULT_SCORE[risk] ?? 50;
  return Math.max(0, Math.min(100, Math.round(n)));
}
