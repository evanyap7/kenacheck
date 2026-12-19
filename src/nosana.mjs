// Nosana second opinion: open model on decentralised GPU inference.
// OpenAI-compatible: https://inference.nosana.com/v1, Bearer nos_... key.
// Set NOSANA_MODEL, or we pick the first model currently being served.
const BASE = process.env.NOSANA_BASE_URL ?? "https://inference.nosana.com/v1";

async function pickModel(key) {
  if (process.env.NOSANA_MODEL) return process.env.NOSANA_MODEL;
  const r = await fetch(`${BASE}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Nosana /models ${r.status}`);
  const data = await r.json();
  const id = data.data?.[0]?.id;
  if (!id) throw new Error("Nosana: no model currently being served — deploy one or set NOSANA_MODEL");
  return id;
}

export async function nosanaVerdict({ message, url, evidence, heuristicFlags }) {
  const key = process.env.NOSANA_API_KEY;
  if (!key) return null;
  const model = await pickModel(key);
  const r = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: `You are an independent second-opinion scam checker for Singapore. Given a forwarded message, its link, sandbox detonation evidence and heuristic flags, reply ONLY JSON: {"risk":"HIGH"|"MEDIUM"|"LOW","score":0-100,"reason":"one short sentence"}. Asking for OTP/password/card/NRIC on a non-official domain is HIGH.` },
        { role: "user", content: JSON.stringify({ message, url, evidence, heuristicFlags }) },
      ],
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error(`Nosana ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data = await r.json();
  const text = data.choices[0].message.content.replace(/^```(?:json)?|```$/g, "").trim();
  return { ...JSON.parse(text), source: `Nosana GPU (${model})` };
}
