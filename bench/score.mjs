#!/usr/bin/env node
// Scores a run. Reads local files only. The report lists case ids, never URLs.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { LABELS, evaluateThresholds, loadCases, loadComparators, parseResults, scoreBench } from "./lib.mjs";

const NAMES = { product: "This product", scamshield: "ScamShield", gsb: "Google Safe Browsing" };
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const cell = (s) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
const share = (count, n, ci) => (n ? `${count}/${n} = ${pct(count / n)} [${pct(ci.low)}, ${pct(ci.high)}]` : "no data");
const list = (ids) => (ids.length ? ids.join(", ") : "none");

function table(system) {
  const out = ["| Group | Cases | Outcome | Count, rate, Wilson 95% | No result | Not run | Not recorded |", "|---|---|---|---|---|---|---|"];
  const groups = [["all", system], ...Object.entries(system.by_language)];
  for (const [group, data] of groups) {
    for (const label of LABELS) {
      const g = data[label];
      if (!g.total) continue;
      Object.entries(g.outcomes).forEach(([outcome, o], i) => {
        const head = i ? ["", "", ""] : [`${cell(group)} ${label}`, g.total];
        const tail = i ? ["", "", ""] : [g.no_result, g.not_run, g.missing];
        out.push(`| ${head[0]} | ${head[1]} | ${outcome} | ${share(o.count, g.scored, o.ci)} | ${tail.join(" | ")} |`);
      });
    }
  }
  return out;
}

function render(score, rules, notes) {
  const h = score.head_to_head;
  const out = [`# Benchmark: ${cell(score.run_label)}`, ""];
  if (score.dry_run) out.push("**DRY RUN: stub results only, these numbers mean nothing.**", "");
  out.push(`Cases: ${score.cases}. With a product result: ${score.scored}. No result: ${list(score.no_result)}.`);
  out.push("Rates use cases with a result as the denominator; the other columns count what was left out.", ...notes.map((n) => `Warning: ${n}`));
  for (const [name, system] of Object.entries(score.systems)) out.push("", `## ${NAMES[name] ?? name}`, "", ...table(system));
  out.push("", "## Legitimate cases by set (this product)", "",
    "Sets come from notes tags: category=bank, else a tag starting with HARD, else ordinary. Bank rows carry no pass mark.", "",
    "| Set | Cases | Correct | Could not check | False alarm: count, rate, Wilson 95% | No result |", "|---|---|---|---|---|---|");
  for (const [set, g] of Object.entries(score.legit_sets)) {
    const o = g.outcomes;
    out.push(`| ${set} | ${g.total} | ${o.correct.count} | ${o.unresolved.count} | ${share(o.false_alarm.count, g.scored, o.false_alarm.ci)} | ${g.no_result} |`);
  }
  const a = h.scam_not_verified, b = h.legit_not_verified;
  out.push("", "## Head to head", "",
    `- (a) Scam cases ScamShield left not_verified that the product caught: ${share(a.product_caught, a.total, a.ci)} (no result: ${a.no_result})`,
    `- (b) Legit cases ScamShield left not_verified that the product got correct: ${share(b.product_correct, b.total, b.ci)} (no result: ${b.no_result})`,
    `- (c) Scam cases the product called LOW (target 0): ${h.scam_called_low.length} (${list(h.scam_called_low)})`,
    `- (d) UNVERIFIED: ${h.unverified.count}${Object.entries(h.unverified.by_evidence_code).map(([k, v]) => `, ${cell(k)}: ${v}`).join("")}`,
    `- (e) duration_ms over ${h.duration_ms.n} results: median ${h.duration_ms.median ?? "no data"}, p90 ${h.duration_ms.p90 ?? "no data"}`,
    `- Product checked a different link from the case url: ${list(score.different_link_checked)}`);
  if (rules) {
    out.push("", "## Thresholds", "", ...rules.map((r) =>
      `- ${r.pass ? "PASS" : "FAIL"} ${r.rule}: ${r.value === null ? "no data" : Number(r.value.toFixed(3))} (limit ${r.limit})`));
  }
  return out.join("\n");
}

const USAGE = "Usage: node bench/score.mjs --cases <csv> --results <jsonl> --label <run-label> [--comparators <csv>] [--thresholds <json>] [--json]";

try {
  const { values: v } = parseArgs({ options: {
    cases: { type: "string" }, results: { type: "string" }, label: { type: "string" },
    comparators: { type: "string" }, thresholds: { type: "string" }, json: { type: "boolean" },
  } });
  if (!v.cases || !v.results || !v.label) throw new Error(`--cases, --results and --label are required\n${USAGE}`);
  const cases = loadCases(readFileSync(v.cases, "utf8"));
  const ids = cases.map((c) => c.id);
  const { results, badLines } = parseResults(readFileSync(v.results, "utf8"));
  const comparators = v.comparators ? loadComparators(readFileSync(v.comparators, "utf8"), ids) : [];
  if (!results.some((r) => r.label === v.label)) throw new Error(`no results with label "${v.label}" in ${v.results}`);
  const score = scoreBench({ cases, results, comparators, runLabel: v.label });
  const notes = [];
  if (badLines) notes.push(`${badLines} unreadable line(s) in the results file were ignored.`);
  const extra = new Set(results.filter((r) => r.label === v.label && !ids.includes(r.id)).map((r) => r.id));
  if (extra.size) notes.push(`results for ids not in the cases file were ignored: ${[...extra].join(", ")}`);
  const rules = v.thresholds ? evaluateThresholds(score, JSON.parse(readFileSync(v.thresholds, "utf8"))) : null;
  console.log(v.json ? JSON.stringify({ ...score, thresholds: rules, warnings: notes }, null, 2) : render(score, rules, notes));
  if (rules?.some((r) => !r.pass)) process.exitCode = 1;
} catch (e) {
  console.error(e.message);
  process.exitCode = 2;
}
