#!/usr/bin/env node
// Runs every case through check(), one at a time. This file makes no network requests itself.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadCases, parseResults } from "./lib.mjs";

const stubCheck = async () => ({
  url: null,
  detonatedIn: "NOT FETCHED (dry run)",
  evidence: null,
  evidenceStatus: { ok: false, code: "dry_run", reason: "stub" },
  verdict: { risk: "UNVERIFIED", score: 0, reasons: ["dry run stub"], source: "dry run stub" },
  secondOpinion: null,
});

function toLine(result, error) {
  const failed = error ?? (result?.error ? String(result.error) : result?.verdict ? null : "check returned no verdict");
  const r = failed ? {} : result;
  const e = r.evidence;
  return {
    risk: r.verdict?.risk ?? null,
    score: r.verdict?.score ?? null,
    evidence_code: r.evidenceStatus?.code ?? null,
    evidence_ok: r.evidenceStatus?.ok ?? null,
    detonated_in: r.detonatedIn ?? null,
    checked_url: r.url ?? null,
    final_url: e?.finalUrl ?? null,
    hops: e?.chain?.length ?? null,
    http_status: e?.status ?? null,
    verdict_source: r.verdict?.source ?? null,
    second_opinion_risk: r.secondOpinion?.risk ?? null,
    reasons: r.verdict?.reasons ?? [],
    page_title: e?.title ?? null,
    page_text: e?.text == null ? null : String(e.text).slice(0, 300),
    qwen_error: r.qwenError ?? null,
    nosana_error: r.nosanaError ?? null,
    error: failed,
  };
}

// Real results hold live scam URLs, and this repo is public. Inside the repo they may only
// go under bench/data/, which is gitignored. Paths outside the repo are the caller's business.
export function outPathAllowed(absOut, repoRoot) {
  const root = repoRoot.endsWith(sep) ? repoRoot : repoRoot + sep;
  if (!absOut.startsWith(root)) return true;
  return absOut.startsWith(root + join("bench", "data") + sep);
}

// A hung check must not stall the whole run. The call itself cannot be cancelled, only abandoned.
function withTimeout(promise, ms) {
  if (!(ms > 0)) return promise;
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export async function runBench({ cases, outPath, runLabel, check, delayMs = 2000, timeoutMs = 120000, only, force = false, dryRun = false, log = console.log }) {
  const unknown = (only ?? []).filter((id) => !cases.some((c) => c.id === id));
  if (unknown.length) throw new Error(`--only: no such case id ${unknown.join(", ")}`);
  const selected = only ? cases.filter((c) => only.includes(c.id)) : cases;

  mkdirSync(dirname(outPath), { recursive: true });
  const existing = existsSync(outPath) ? readFileSync(outPath, "utf8") : "";
  // close off a half-written line left by a crash so the next line stays readable
  if (existing && !existing.endsWith("\n")) appendFileSync(outPath, "\n");
  // dry run lines never count as done for a real run
  const done = new Set(parseResults(existing).results
    .filter((r) => r.label === runLabel && (dryRun || !r.dry_run)).map((r) => r.id));

  const tally = { ran: 0, skipped: 0, errors: 0, risks: {} };
  for (const [i, c] of selected.entries()) {
    const prefix = `[${i + 1}/${selected.length}] ${c.id}`;
    if (!force && done.has(c.id)) {
      tally.skipped++;
      log(`${prefix} skipped (already in results for "${runLabel}")`);
      continue;
    }
    if (tally.ran && delayMs > 0) await sleep(delayMs);
    const startedAt = new Date().toISOString();
    const t0 = performance.now();
    let result, thrown = null;
    try { result = await withTimeout(Promise.resolve(check(c.message, { notify: false })), timeoutMs); }
    catch (e) { thrown = String(e?.message ?? e); }
    const line = {
      id: c.id, label: runLabel, started_at: startedAt,
      duration_ms: Math.round(performance.now() - t0),
      ...toLine(result, thrown),
      ...(dryRun && { dry_run: true }),
    };
    appendFileSync(outPath, JSON.stringify(line) + "\n");
    tally.ran++;
    if (line.error) tally.errors++;
    else tally.risks[line.risk] = (tally.risks[line.risk] ?? 0) + 1;
    log(`${prefix} ${line.error ? `ERROR ${line.error.slice(0, 120)}` : `${line.risk} (${line.evidence_code})`} ${line.duration_ms}ms`);
  }
  const risks = Object.entries(tally.risks).map(([k, v]) => `${k} ${v}`).join(", ");
  log(`Done: ran ${tally.ran}, skipped ${tally.skipped}, errors ${tally.errors}${risks ? `; ${risks}` : ""}`);
  return tally;
}

const USAGE = "Usage: node bench/run.mjs --cases <csv> --out <jsonl> --label <run-label> [--delay-ms 2000] [--timeout-ms 120000] [--only id,id] [--force] [--dry-run]";

async function main() {
  let v, delayMs, timeoutMs, cases;
  try {
    ({ values: v } = parseArgs({ options: {
      cases: { type: "string" }, out: { type: "string" }, label: { type: "string" },
      "delay-ms": { type: "string" }, "timeout-ms": { type: "string" }, only: { type: "string" },
      force: { type: "boolean" }, "dry-run": { type: "boolean" },
    } }));
    if (!v.cases || !v.out || !v.label) throw new Error("--cases, --out and --label are required");
    delayMs = Number(v["delay-ms"] ?? (v["dry-run"] ? 0 : 2000));
    if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error("--delay-ms must be a number of 0 or more");
    timeoutMs = Number(v["timeout-ms"] ?? 120000);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new Error("--timeout-ms must be a number of 0 or more (0 means no limit)");
    if (!v["dry-run"] && !outPathAllowed(resolve(v.out), fileURLToPath(new URL("..", import.meta.url))))
      throw new Error("--out is inside this public repo but not under bench/data/, which is the only gitignored place for real results");
    cases = loadCases(readFileSync(v.cases, "utf8"));
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    process.exit(2);
  }
  let check = stubCheck;
  if (!v["dry-run"]) {
    const env = new URL("../src/env.mjs", import.meta.url);
    if (existsSync(env)) (await import(env.href)).loadEnv?.();
    ({ check } = await import("../src/check.mjs"));
  }
  await runBench({
    cases, check, delayMs, timeoutMs, outPath: v.out, runLabel: v.label, force: v.force, dryRun: v["dry-run"],
    only: v.only?.split(",").map((s) => s.trim()).filter(Boolean),
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
