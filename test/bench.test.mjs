import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseCsv, writeCsv, loadCases, loadComparators, parseResults, outcomeFor, wilson,
  percentile, scoreBench, evaluateThresholds, caseTags, legitSet,
} from "../bench/lib.mjs";
import { runBench, outPathAllowed } from "../bench/run.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = (t) => {
  const d = mkdtempSync(join(tmpdir(), "bench-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const HEADER = ["id", "collected_at", "source", "label", "language", "message", "url", "notes"];
const mkCase = (id, label = "scam", extra = {}) => ({
  id, collected_at: "2026-01-01", source: "test", label, language: "en",
  message: `see https://${id}.example.com/x now`, url: `https://${id}.example.com/x`, notes: "", ...extra,
});
const casesCsv = (cases) => writeCsv(cases, HEADER);
const result = (risk, extra = {}) => ({
  url: "https://a.example.com/x", host: "a.example.com", detonatedIn: "Daytona sandbox",
  evidence: { finalUrl: "https://b.example.com/", chain: [{ url: "a", status: 302 }, { url: "b", status: 200 }], status: 200, title: "T", text: "p".repeat(500) },
  evidenceStatus: { ok: true, code: "ok", reason: "" },
  verdict: { risk, score: 70, reasons: ["r1"], source: "stub" },
  secondOpinion: { risk: "LOW", reason: "x" }, ...extra,
});
const lines = (path) => parseResults(readFileSync(path, "utf8")).results;
const run = (dir, check, cases, extra = {}) =>
  runBench({ cases, outPath: join(dir, "r.jsonl"), runLabel: "a", check, delayMs: 0, log: () => {}, ...extra });

test("CSV round trip keeps commas, quotes, newlines, Chinese and strips a BOM", () => {
  const rows = [{ a: 'one, two "three"', b: "line1\nline2\r\nline3", c: "您的包裹，请点击" }, { a: "", b: " x ", c: '"' }];
  const text = writeCsv(rows, ["a", "b", "c"]);
  const expected = [["a", "b", "c"], ...rows.map((r) => [r.a, r.b, r.c])];
  assert.deepEqual(parseCsv(text), expected);
  assert.deepEqual(parseCsv("\uFEFF" + text), expected);
});

test("CSV parser handles CRLF files, skips blank lines and rejects broken quoting", () => {
  assert.deepEqual(parseCsv("a,b\r\n1,2\r\n\r\n3,\r\n"), [["a", "b"], ["1", "2"], ["3", ""]]);
  assert.throws(() => parseCsv('a,b\n"oops,2'), /unterminated/i);
  assert.throws(() => parseCsv('a,b\n"x"y,2'), /line 2/);
});

test("cases load, and schema errors name the problem", () => {
  const good = mkCase("s1", "scam", { language: "zh", message: "快点 https://s1.example.com/x\n好, 吗" , url: "https://s1.example.com/x" });
  assert.deepEqual(loadCases("\uFEFF" + casesCsv([good])), [good]);
  const bad = (c, re) => assert.throws(() => loadCases(casesCsv(c)), re);
  bad([mkCase("s1", "spam")], /s1.*label/);
  bad([mkCase("s1", "scam", { message: "no link" })], /s1.*message.*url/);
  bad([mkCase("s1"), mkCase("s1")], /duplicate.*s1/i);
  bad([mkCase("s1", "scam", { source: "" })], /s1.*source/);
  bad([mkCase("s1", "scam", { collected_at: "yesterday" })], /s1.*collected_at/);
  bad([mkCase("a,b")], /id/);
  assert.throws(() => loadCases("id,label\n1,scam\n"), /missing column.*collected_at/i);
  assert.throws(() => loadCases(writeCsv([mkCase("s1")], [...HEADER, "lable"])), /unknown column.*lable/i);
  assert.throws(() => loadCases(HEADER.join(",") + "\na,b\n"), /row 2.*fields/i);
  assert.throws(() => loadCases(HEADER.join(",") + "\n"), /no cases/i);
});

test("comparators are validated", () => {
  const h = "id,system,result,checked_at,notes\n";
  assert.equal(loadComparators(h + "s1,scamshield,not_verified,2026-01-01,\ns1,gsb,flagged,2026-01-01,\n").length, 2);
  assert.throws(() => loadComparators(h + "s1,norton,scam,x,\n"), /system.*norton/);
  assert.throws(() => loadComparators(h + "s1,scamshield,flagged,x,\n"), /result.*flagged.*scamshield/);
  assert.throws(() => loadComparators(h + "s1,gsb,looks_ok,x,\n"), /result.*looks_ok.*gsb/);
  assert.throws(() => loadComparators(h + "s1,gsb,flagged,x,\ns1,gsb,flagged,x,\n"), /duplicate/i);
  assert.throws(() => loadComparators(h + "zz,gsb,flagged,x,\n", ["s1"]), /zz.*not in the cases/);
});

test("every outcome mapping", () => {
  const table = {
    product: { scam: { HIGH: "caught", MEDIUM: "caught", UNVERIFIED: "unresolved", LOW: "missed" },
      legit: { LOW: "correct", UNVERIFIED: "unresolved", HIGH: "false_alarm", MEDIUM: "false_alarm" } },
    scamshield: { scam: { scam: "caught", not_verified: "unresolved", looks_ok: "missed", not_run: "not_run" },
      legit: { looks_ok: "correct", not_verified: "unresolved", scam: "false_alarm", not_run: "not_run" } },
    gsb: { scam: { flagged: "caught", not_flagged: "unresolved", not_run: "not_run" },
      legit: { flagged: "false_alarm", not_flagged: "correct", not_run: "not_run" } },
  };
  for (const [system, byLabel] of Object.entries(table))
    for (const [label, map] of Object.entries(byLabel))
      for (const [value, outcome] of Object.entries(map))
        assert.equal(outcomeFor(system, label, value), outcome, `${system} ${label} ${value}`);
  assert.equal(outcomeFor("product", "scam", null), "no_result");
  assert.equal(outcomeFor("product", "scam", "BANANA"), "no_result");
});

test("Wilson interval matches known values", () => {
  const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-4, `${got} vs ${want}`);
  near(wilson(8, 10).low, 0.4902); near(wilson(8, 10).high, 0.9433);
  near(wilson(0, 10).low, 0); near(wilson(0, 10).high, 0.2775);
  assert.equal(wilson(0, 0), null);
});

test("percentiles", () => {
  assert.equal(percentile([4, 1, 3, 2], 50), 2.5);
  assert.equal(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 90), 90);
  assert.equal(percentile([], 50), null);
});

test("runner passes notify:false, records fields and never needs the network", async (t) => {
  const dir = tmp(t), seen = [];
  await run(dir, async (message, opts) => { seen.push([message, opts]); return result("HIGH"); }, [mkCase("s1")]);
  assert.deepEqual(seen, [[mkCase("s1").message, { notify: false }]]);
  const [l] = lines(join(dir, "r.jsonl"));
  assert.ok(!Number.isNaN(Date.parse(l.started_at)));
  assert.equal(typeof l.duration_ms, "number");
  assert.deepEqual(
    [l.id, l.label, l.risk, l.score, l.evidence_code, l.evidence_ok, l.detonated_in, l.final_url, l.hops, l.http_status, l.verdict_source, l.second_opinion_risk, l.reasons, l.page_title, l.page_text.length, l.qwen_error, l.nosana_error, l.error],
    ["s1", "a", "HIGH", 70, "ok", true, "Daytona sandbox", "https://b.example.com/", 2, 200, "stub", "LOW", ["r1"], "T", 300, null, null, null]);
});

test("thrown and returned errors are recorded and the run continues", async (t) => {
  const dir = tmp(t);
  const check = async (m) => {
    if (m.includes("s1")) throw new Error("boom");
    if (m.includes("s2")) return { error: "No link found" };
    return result("LOW", { evidence: null, secondOpinion: null, qwenError: "q down" });
  };
  const tally = await run(dir, check, [mkCase("s1"), mkCase("s2"), mkCase("s3")]);
  const [a, b, c] = lines(join(dir, "r.jsonl"));
  assert.match(a.error, /boom/); assert.equal(a.risk, null);
  assert.equal(b.error, "No link found");
  assert.deepEqual([c.risk, c.final_url, c.hops, c.qwen_error], ["LOW", null, null, "q down"]);
  assert.deepEqual([tally.ran, tally.errors, tally.skipped], [3, 2, 0]);
});

test("each line is on disk before the next case starts", async (t) => {
  const dir = tmp(t), counts = [];
  await run(dir, async () => {
    try { counts.push(lines(join(dir, "r.jsonl")).length); } catch { counts.push(0); }
    return result("LOW");
  }, [mkCase("s1"), mkCase("s2"), mkCase("s3")]);
  assert.deepEqual(counts, [0, 1, 2]);
});

test("resume skips done cases per label, --force and --only work", async (t) => {
  const dir = tmp(t), called = [];
  const check = async (m) => { called.push(m.match(/s\d/)[0]); return result("LOW"); };
  const cases = [mkCase("s1"), mkCase("s2")];
  await run(dir, check, cases, { only: ["s1"] });
  appendFileSync(join(dir, "r.jsonl"), '{"id":"s2","label":"a","ri'); // crash mid write
  const t2 = await run(dir, check, cases);
  assert.deepEqual(called, ["s1", "s2"]);
  assert.equal(t2.skipped, 1);
  await run(dir, check, cases);
  assert.equal(called.length, 2);
  await run(dir, check, cases, { force: true, only: ["s2"] });
  await run(dir, check, cases, { runLabel: "b" });
  assert.deepEqual(called, ["s1", "s2", "s2", "s1", "s2"]);
  assert.equal(lines(join(dir, "r.jsonl")).length, 5);
  await assert.rejects(run(dir, check, cases, { only: ["nope"] }), /nope/);
});

test("dry run lines do not count as done for a real run", async (t) => {
  const dir = tmp(t);
  await run(dir, async () => result("LOW"), [mkCase("s1")], { dryRun: true });
  let real = 0;
  await run(dir, async () => { real++; return result("HIGH"); }, [mkCase("s1")]);
  assert.equal(real, 1);
  const s = scoreBench({ cases: [mkCase("s1")], results: lines(join(dir, "r.jsonl")), runLabel: "a" });
  assert.equal(s.dry_run, false);
  assert.equal(s.systems.product.scam.outcomes.caught.count, 1);
});

const fixture = () => {
  const cases = [mkCase("s1"), mkCase("s2"), mkCase("s3", "scam", { language: "zh" }), mkCase("s4"), mkCase("l1", "legit"), mkCase("l2", "legit")];
  const line = (id, risk, duration_ms, extra = {}) => ({ id, label: "a", risk, duration_ms, evidence_code: "ok", checked_url: `https://${id}.example.com/x`, error: null, ...extra });
  const results = [
    line("s1", "LOW", 999), line("s1", "HIGH", 100), // later line wins
    line("s2", "LOW", 200), line("s3", "UNVERIFIED", 300, { evidence_code: "unreachable" }),
    line("s4", null, 5, { error: "boom" }),
    line("l1", "LOW", 400), line("l2", "HIGH", 500, { checked_url: "https://other.example.org/" }),
    { ...line("l1", "HIGH", 1), label: "other" },
  ];
  const rows = [["s1", "not_verified"], ["s2", "not_verified"], ["s3", "scam"], ["s4", "not_verified"], ["l1", "not_verified"], ["l2", "not_run"]];
  const comparators = rows.map(([id, res]) => ({ id, system: "scamshield", result: res, checked_at: "2026-01-01", notes: "" }));
  return { cases, results, comparators, runLabel: "a" };
};

test("scoring: rates, head-to-head, languages, no_result and not_run", () => {
  const s = scoreBench(fixture());
  const p = s.systems.product;
  assert.equal(p.scam.total, 4);
  assert.equal(p.scam.scored, 3);
  assert.equal(p.scam.no_result, 1);
  assert.deepEqual([p.scam.outcomes.caught.count, p.scam.outcomes.unresolved.count, p.scam.outcomes.missed.count], [1, 1, 1]);
  assert.deepEqual(p.scam.outcomes.caught.ci, wilson(1, 3));
  assert.equal(p.legit.outcomes.false_alarm.rate, 0.5);
  assert.equal(p.by_language.zh.scam.outcomes.unresolved.count, 1);
  assert.equal(s.systems.scamshield.legit.not_run, 1);
  assert.equal(s.systems.gsb.scam.missing, 4);
  const h = s.head_to_head;
  assert.deepEqual([h.scam_not_verified.total, h.scam_not_verified.product_caught, h.scam_not_verified.no_result], [3, 1, 1]);
  assert.deepEqual([h.legit_not_verified.total, h.legit_not_verified.product_correct], [1, 1]);
  assert.deepEqual(h.scam_called_low, ["s2"]);
  assert.deepEqual(h.unverified, { count: 1, by_evidence_code: { unreachable: 1 } });
  assert.deepEqual(h.duration_ms, { n: 5, median: 300, p90: 500 });
  assert.deepEqual(s.no_result, ["s4"]);
  assert.deepEqual(s.different_link_checked, ["l2"]);
});

test("thresholds PASS and FAIL, typos and empty data never pass silently", () => {
  const s = scoreBench(fixture());
  const pass = evaluateThresholds(s, { max_scam_called_low: 1, min_caught_of_scamshield_not_verified: 0.3, max_false_alarm_rate_legit: 0.5, max_unverified_rate: 0.2, max_no_result: 1 });
  assert.deepEqual(pass.map((r) => r.pass), [true, true, true, true, true]);
  const fail = evaluateThresholds(s, { max_scam_called_low: 0, min_caught_of_scamshield_not_verified: 0.6, max_false_alarm_rate_legit: 0.1, max_unverified_rate: 0.1, max_no_result: 0 });
  assert.deepEqual(fail.map((r) => r.pass), [false, false, false, false, false]);
  const empty = scoreBench({ cases: [mkCase("s1")], results: [], runLabel: "a" });
  assert.ok(evaluateThresholds(empty, { max_scam_called_low: 0, min_caught_of_scamshield_not_verified: 0, max_false_alarm_rate_legit: 1, max_unverified_rate: 1 }).every((r) => !r.pass));
  assert.throws(() => evaluateThresholds(s, { max_scam_caled_low: 0 }), /unknown threshold/i);
  assert.throws(() => evaluateThresholds(s, { max_scam_called_low: "0" }), /number/);
  assert.throws(() => evaluateThresholds(s, {}), /no rules/i);
});

test("notes tags sort legit cases into ordinary, hard and bank sets", () => {
  assert.deepEqual(caseTags(mkCase("a", "legit")), { hard: false, category: null });
  assert.deepEqual(caseTags(mkCase("a", "legit", { notes: "category=gov; org=X; HARD: urgent wording" })), { hard: true, category: "gov" });
  assert.equal(legitSet(mkCase("a", "legit", { notes: "category=telco; org=X" })), "ordinary");
  assert.equal(legitSet(mkCase("a", "legit", { notes: "category=gov; HARD" })), "hard");
  assert.equal(legitSet(mkCase("a", "legit", { notes: "category=bank; org=Y; HARD: otp wording" })), "bank");
  // only a tag that starts with HARD counts, not the word inside a remark
  assert.equal(legitSet(mkCase("a", "legit", { notes: "category=courier; not a HARD case" })), "ordinary");
});

test("pass mark rules: scam caught rate and false alarms per legit set", () => {
  const cases = [
    mkCase("s1"), mkCase("s2"), mkCase("s3"), mkCase("s4"),
    mkCase("o1", "legit"), mkCase("o2", "legit", { notes: "category=telco" }), mkCase("o3", "legit", { notes: "category=gov" }),
    mkCase("h1", "legit", { notes: "category=gov; HARD: urgent" }), mkCase("h2", "legit", { notes: "category=courier; HARD: fee" }),
    mkCase("b1", "legit", { notes: "category=bank; HARD: otp" }),
  ];
  const risks = { s1: "HIGH", s2: "MEDIUM", s3: "UNVERIFIED", s4: "HIGH", o1: "LOW", o2: "HIGH", o3: "LOW", h1: "MEDIUM", h2: "LOW", b1: "HIGH" };
  const results = Object.entries(risks).map(([id, risk]) => ({ id, label: "a", risk, error: null }));
  const s = scoreBench({ cases, results, runLabel: "a" });
  const sets = s.legit_sets;
  assert.deepEqual([sets.ordinary.total, sets.hard.total, sets.bank.total], [3, 2, 1]);
  assert.equal(sets.ordinary.outcomes.false_alarm.count, 1);
  assert.equal(sets.hard.outcomes.false_alarm.rate, 0.5);
  assert.equal(sets.bank.outcomes.false_alarm.rate, 1);
  // a scam link that could not be checked stays in the denominator: 3 caught of 4
  const rule = (name, limit) => evaluateThresholds(s, { [name]: limit })[0];
  assert.deepEqual([rule("min_scam_caught_rate", 0.75).value, rule("min_scam_caught_rate", 0.75).pass], [0.75, true]);
  assert.equal(rule("min_scam_caught_rate", 0.8).pass, false);
  assert.equal(rule("max_false_alarm_rate_legit_ordinary", 0.34).pass, true);
  assert.equal(rule("max_false_alarm_rate_legit_ordinary", 0.1).pass, false);
  assert.equal(rule("max_false_alarm_rate_legit_hard", 0.5).pass, true);
  assert.equal(rule("max_false_alarm_rate_legit_hard", 0.25).pass, false);
  // the bank row's false alarm touches neither gated set
  assert.equal(sets.ordinary.outcomes.false_alarm.rate, 1 / 3);
  const empty = scoreBench({ cases: [mkCase("s1")], results: [], runLabel: "a" });
  assert.ok(evaluateThresholds(empty, { min_scam_caught_rate: 0, max_false_alarm_rate_legit_ordinary: 1, max_false_alarm_rate_legit_hard: 1 }).every((r) => !r.pass));
});

test("the pass mark files hold the numbers fixed on 2026-12-23", () => {
  const read = (f) => JSON.parse(readFileSync(join(root, "bench", f), "utf8"));
  assert.deepEqual(read("thresholds.json"), {
    max_scam_called_low: 0,
    min_scam_caught_rate: 0.8,
    max_false_alarm_rate_legit_ordinary: 0.1,
    max_false_alarm_rate_legit_hard: 0.25,
    max_unverified_rate: 0.3,
    max_no_result: 0,
  });
  assert.deepEqual(read("thresholds.scamshield.json"), { min_caught_of_scamshield_not_verified: 0.6 });
});

test("CLI: dry run then score on the example files", (t) => {
  const dir = tmp(t), out = join(dir, "r.jsonl");
  const cli = (script, args) => execFileSync(process.execPath, [join(root, "bench", script), ...args], { encoding: "utf8", cwd: root });
  const cases = join(root, "bench/cases.example.csv");
  const comparators = join(root, "bench/comparators.example.csv");
  assert.match(cli("run.mjs", ["--cases", cases, "--out", out, "--label", "dry", "--dry-run"]), /ran \d+/);
  const md = cli("score.mjs", ["--cases", cases, "--results", out, "--label", "dry", "--comparators", comparators]);
  assert.match(md, /DRY RUN/);
  assert.match(md, /Head to head/);
  assert.match(md, /Legitimate cases by set/);
  const json = JSON.parse(cli("score.mjs", ["--cases", cases, "--results", out, "--label", "dry", "--json"]));
  assert.equal(json.run_label, "dry");
  writeFileSync(join(dir, "t.json"), '{"max_no_result":0,"max_unverified_rate":0}');
  const r = spawnSync(process.execPath, [join(root, "bench/score.mjs"), "--cases", cases, "--results", out, "--label", "dry", "--thresholds", join(dir, "t.json")], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL max_unverified_rate/);
  assert.equal(spawnSync(process.execPath, [join(root, "bench/run.mjs")]).status, 2);
});

test("example files use reserved domains only", () => {
  for (const f of ["cases.example.csv", "comparators.example.csv"]) {
    const text = readFileSync(join(root, "bench", f), "utf8");
    for (const [, host] of text.matchAll(/https?:\/\/([^\/\s",]+)/g))
      assert.match(host, /(^|\.)(example\.(com|org)|invalid)$/);
  }
  assert.ok(loadCases(readFileSync(join(root, "bench/cases.example.csv"), "utf8")).some((c) => c.language === "zh"));
});

test("a hung check times out, is recorded as an error, and the run continues", async (t) => {
  const dir = tmp(t);
  let n = 0;
  const check = async () => (++n === 1 ? new Promise(() => {}) : result("HIGH"));
  const tally = await run(dir, check, [mkCase("a"), mkCase("b")], { timeoutMs: 30 });
  const out = lines(join(dir, "r.jsonl"));
  assert.equal(out.length, 2);
  assert.match(out[0].error, /timed out after 30 ms/);
  assert.equal(out[0].risk, null);
  assert.equal(out[1].risk, "HIGH");
  assert.deepEqual([tally.ran, tally.errors], [2, 1]);
});

test("output inside the repo is only allowed under bench/data", () => {
  const repo = "/repo/kenacheck";
  assert.equal(outPathAllowed("/repo/kenacheck/bench/data/results.jsonl", repo), true);
  assert.equal(outPathAllowed("/repo/kenacheck/bench/data/sub/r.jsonl", repo), true);
  assert.equal(outPathAllowed("/tmp/elsewhere/r.jsonl", repo), true);
  assert.equal(outPathAllowed("/repo/kenacheck/results.jsonl", repo), false);
  assert.equal(outPathAllowed("/repo/kenacheck/bench/results.jsonl", repo), false);
  assert.equal(outPathAllowed("/repo/kenacheck/bench/database/r.jsonl", repo), false);
  assert.equal(outPathAllowed("/repo/kenacheck-other/r.jsonl", repo), true);
});

test("CLI refuses a real run that would write results into the tracked tree", () => {
  const r = spawnSync(process.execPath, [join(root, "bench/run.mjs"), "--cases", join(root, "bench/cases.example.csv"),
    "--out", join(root, "bench/leak.jsonl"), "--label", "x"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /bench\/data/);
});
