// The whole check: message in, verdict out. Importing this opens no port and reads no files.
import { extractUrls, analyzeMessage, analyzePage, ruleVerdict, evidenceStatus, UNVERIFIED_ADVICE, WARN_ADVICE } from "./analyze.mjs";
import { detonate } from "./detonate.mjs";
import { qwenVerdict } from "./qwen.mjs";
import { nosanaVerdict } from "./nosana.mjs";
import { sendToAlook } from "./alook.mjs";

// Unknown risk values rank as -1 so they can never raise the verdict.
const rank = (r) => ({ LOW: 0, MEDIUM: 1, HIGH: 2 })[String(r ?? "").toUpperCase()] ?? -1;

// opts.detonate: (url) => Promise<{ where, page }>, replaces the default detonation.
// opts.notify: false skips the chat room post. opts.models: { qwenVerdict, nosanaVerdict } overrides.
export async function check(message, opts = {}) {
  const { notify = true, models = {} } = opts;
  const urls = extractUrls(message);
  if (!urls.length) return { error: "No link found in that message. Paste the full message including the link." };
  const url = urls[0];
  const msg = analyzeMessage(message, url);
  let detonation;
  try { detonation = await (opts.detonate ?? detonate)(url); }
  catch (e) { detonation = { where: `Detonation failed: ${e.message}`, page: null }; }
  // Models and rules judge the page only: no third-party opinion, and no link to a private scan.
  const { thirdParty, scanId, resultUrl, ...seen } = detonation.page ?? {};
  const evidence = detonation.page ? seen : null;
  const status = evidenceStatus(detonation);
  const page = evidence ? analyzePage(evidence) : { score: 0, flags: [] };
  const flags = [...msg.flags, ...page.flags];
  // Qwen Cloud (primary) + Nosana GPU (independent second opinion), in parallel.
  const input = { message, url, evidence, evidenceStatus: status, heuristicFlags: flags };
  const [q, n] = await Promise.allSettled([
    (models.qwenVerdict ?? qwenVerdict)(input),
    (models.nosanaVerdict ?? nosanaVerdict)(input),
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
  // The advice written for a LOW verdict is reassuring, so it must not outlive unread evidence,
  // not even when the second opinion raises the risk below.
  if (!status.ok && rank(verdict.risk) < 1) verdict = { ...verdict, ...UNVERIFIED_ADVICE, reasons: flags.slice(0, 3) };
  // Safety consensus: never let a second opinion talk us DOWN from a higher risk.
  try {
    if (secondOpinion && rank(secondOpinion.risk) > rank(verdict.risk)) {
      const s = Number(secondOpinion.score), base = Number(verdict.score);
      // A raised LOW must not keep its "no red flags" advice. Unread links already carry their own.
      if (status.ok && rank(verdict.risk) < 1) verdict = { ...verdict, ...WARN_ADVICE };
      verdict = { ...verdict, risk: String(secondOpinion.risk).toUpperCase(),
        score: Math.max(Number.isFinite(base) ? base : 0, Number.isFinite(s) ? s : 0),
        reasons: [...(verdict.reasons ?? []), `Nosana second opinion raised this: ${secondOpinion.reason}`] };
    }
  } catch (e) { detonation.nosanaError = detonation.nosanaError ?? `consensus skipped: ${e.message}`; }
  // A link that pushes an app installer is HIGH whatever a model says. Rules may raise, never lower.
  if (page.installer) {
    const reasons = [page.installer, ...(verdict.reasons ?? []).filter((r) => r !== page.installer)];
    // A model that already warned keeps its own advice; reassuring or unread advice is replaced.
    verdict = { ...verdict, ...(rank(verdict.risk) < 1 && WARN_ADVICE), risk: "HIGH",
      score: Math.max(Number(verdict.score) || 0, 75), reasons };
  }
  // Evidence gate: absence of evidence can never produce LOW. No model output can override this.
  if (!status.ok) {
    const unread = `We could not read the page itself. ${status.reason}`;
    verdict = rank(verdict.risk) < 1
      ? { ...verdict, risk: "UNVERIFIED", reasons: [unread, ...(verdict.reasons ?? [])] }
      : { ...verdict, reasons: [...(verdict.reasons ?? []), unread] };
  }
  let alook = { sent: false, detail: notify ? "not attempted" : "skipped" };
  if (notify) {
    try { alook = await sendToAlook({ message, url, verdict, secondOpinion }); }
    catch (e) { alook = { sent: false, detail: e.message }; }
  }
  const ran = {
    // A page came back from another machine. NOT FETCHED, NOT SCANNED, NOT READ and LOCAL do not count.
    detonation: Boolean(detonation.page) && !/^(NOT |LOCAL|Detonation failed)/.test(String(detonation.where ?? "")),
    daytona: String(detonation.where ?? "").startsWith("Daytona"),
    qwen: String(verdict.source ?? "").startsWith("Qwen Cloud"),
    nosana: Boolean(secondOpinion),
    alook: Boolean(alook?.sent),
  };
  return { url, host: msg.host, detonatedIn: detonation.where, evidence: detonation.page, evidenceStatus: status,
    qwenError: detonation.qwenError ?? null, nosanaError: detonation.nosanaError ?? null,
    verdict, secondOpinion, alook, ran };
}
