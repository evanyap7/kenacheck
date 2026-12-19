// Qwen Cloud verdict over the detonation evidence. OpenAI-compatible API.
// No key -> caller falls back to ruleVerdict() and labels it. Never fake a Qwen call.
const BASE = process.env.QWEN_BASE_URL ?? "https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1";
const MODEL = process.env.QWEN_MODEL ?? "qwen3.8-flash";

export async function qwenVerdict({ message, url, evidence, heuristicFlags }) {
  const key = process.env.DASHSCOPE_API_KEY ?? process.env.QWEN_API_KEY;
  if (!key) return null;
  const r = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: MODEL,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: `You are KenaCheck, a Singapore scam-link checker for elderly users. Given a forwarded message, its link, evidence gathered by safely detonating the link in a sandbox, and heuristic flags, return ONLY JSON: {"risk":"HIGH"|"MEDIUM"|"LOW","score":0-100,"reasons":[up to 4 short plain-English reasons an elderly person would understand],"tellAhMaEn":"one short warning message to forward to a parent","tellAhMaZh":"same warning in Simplified Chinese"}. Be decisive. Asking for OTP/password/card/NRIC on a non-official domain is HIGH.` },
        { role: "user", content: JSON.stringify({ message, url, evidence, heuristicFlags }) },
      ],
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`Qwen Cloud ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data = await r.json();
  const verdict = JSON.parse(data.choices[0].message.content);
  return { ...verdict, source: `Qwen Cloud (${MODEL})` };
}
