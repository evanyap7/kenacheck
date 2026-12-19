// Alook family safety room: POST the verdict to a Custom app Trigger,
// which wakes your bot in the shared Alook channel.
// Setup: Alook → My Bots → (your bot) → Triggers → Custom app → copy Trigger link.
export async function sendToAlook({ message, url, verdict, secondOpinion }) {
  const trigger = process.env.ALOOK_TRIGGER_URL;
  if (!trigger) return { sent: false, detail: "ALOOK_TRIGGER_URL not set" };
  const icon = verdict.risk === "HIGH" ? "🔴" : verdict.risk === "MEDIUM" ? "🟠" : "🟢";
  const text = [
    `🛡️ KenaCheck verdict: ${icon} ${verdict.risk} RISK (${verdict.score}/100)`,
    `Link: ${url}`,
    `Why: ${(verdict.reasons ?? []).join("; ")}`,
    secondOpinion ? `Second opinion (${secondOpinion.source}): ${secondOpinion.risk} — ${secondOpinion.reason}` : null,
    `Tell Ah Ma: ${verdict.tellAhMaEn} ${verdict.tellAhMaZh}`,
    `Original message: ${message}`,
  ].filter(Boolean).join("\n");
  const headers = { "content-type": "application/json" };
  if (process.env.ALOOK_WEBHOOK_SECRET) headers["x-webhook-secret"] = process.env.ALOOK_WEBHOOK_SECRET;
  const r = await fetch(trigger, { method: "POST", headers, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10000) });
  return { sent: r.ok, detail: `Alook trigger responded ${r.status}` };
}
