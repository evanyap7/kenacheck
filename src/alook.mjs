// Alook family safety room: POST the verdict to a Custom app Trigger,
// which wakes your bot in the shared Alook channel.
// Setup: Alook > My Bots > (your bot) > Triggers > Custom app > copy Trigger link.
// The trigger accepts any JSON body and hands it to the bot as data, so we send
// the verdict as structured fields plus a ready-to-post `text` summary.
export async function sendToAlook({ message, url, verdict, secondOpinion }) {
  const trigger = process.env.ALOOK_TRIGGER_URL;
  if (!trigger) return { sent: false, detail: "ALOOK_TRIGGER_URL not set" };
  // UNVERIFIED: no score and no "LOW" second opinion in the post, both would read as reassurance.
  const unverified = verdict.risk === "UNVERIFIED";
  const icon = verdict.risk === "HIGH" ? "🔴" : verdict.risk === "MEDIUM" ? "🟠" : "🟢";
  const text = [
    unverified ? "🛡️ KenaCheck verdict: ⚪ Could not check this link" : `🛡️ KenaCheck verdict: ${icon} ${verdict.risk} RISK (${verdict.score}/100)`,
    `Link: ${url}`,
    `Why: ${(verdict.reasons ?? []).join("; ")}`,
    secondOpinion && !unverified ? `Second opinion (${secondOpinion.source}): ${secondOpinion.risk}: ${secondOpinion.reason}` : null,
    `Tell Ah Ma: ${verdict.tellAhMaEn ?? ""} ${verdict.tellAhMaZh ?? ""}`,
    `Original message: ${message}`,
  ].filter(Boolean).join("\n");
  const headers = { "content-type": "application/json" };
  if (process.env.ALOOK_WEBHOOK_SECRET) headers["x-webhook-secret"] = process.env.ALOOK_WEBHOOK_SECRET;
  const payload = {
    source: "KenaCheck", event: "scam_link_verdict",
    risk: verdict.risk, score: verdict.score, url,
    reasons: verdict.reasons ?? [],
    secondOpinion: secondOpinion ? { by: secondOpinion.source, risk: secondOpinion.risk, reason: secondOpinion.reason } : null,
    tellAhMaEn: verdict.tellAhMaEn ?? "", tellAhMaZh: verdict.tellAhMaZh ?? "",
    text,
  };
  const r = await fetch(trigger, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
  if (r.ok) return { sent: true, detail: `Alook trigger responded ${r.status}` };
  let body = "";
  try { body = (await r.text()).slice(0, 120); } catch (e) { body = `(could not read body: ${e.message})`; }
  return { sent: false, detail: `Alook trigger responded ${r.status}${body ? `: ${body}` : ""}` };
}
