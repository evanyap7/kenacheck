// Pure benchmark functions: no file system, no network.

export function parseCsv(input) {
  const text = String(input).replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], field = "", quoted = false, closed = false, line = 1;
  const endField = () => { row.push(field); field = ""; closed = false; };
  const endRow = () => {
    const blank = row.length === 0 && field === "" && !closed;
    endField();
    if (!blank) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") line++;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === ",") endField();
    else if (c === "\n") endRow();
    else if (c === "\r" && text[i + 1] === "\n") continue;
    else if (closed) throw new Error(`CSV line ${line}: text after a closing quote`);
    else if (c === '"' && field === "") quoted = true;
    else field += c;
  }
  if (quoted) throw new Error("CSV: unterminated quoted field");
  if (field !== "" || row.length || closed) endRow();
  return rows;
}

export function writeCsv(records, header) {
  const cell = (v) => {
    const s = String(v ?? "");
    return /[",\r\n\uFEFF]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [header, ...records.map((r) => header.map((h) => r[h]))]
    .map((row) => row.map(cell).join(",") + "\n").join("");
}

const CASE_COLUMNS = ["id", "collected_at", "source", "label", "language", "message", "url", "notes"];
const COMPARATOR_COLUMNS = ["id", "system", "result", "checked_at", "notes"];
export const LABELS = ["scam", "legit"];

function readTable(text, columns, name) {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map((h) => h.trim());
  const missing = columns.filter((c) => !names.includes(c));
  if (missing.length) throw new Error(`${name}: missing column(s) ${missing.join(", ")}`);
  const unknown = names.filter((n) => n && !columns.includes(n));
  if (unknown.length) throw new Error(`${name}: unknown column(s) ${unknown.join(", ")}`);
  return rows.map((row, i) => {
    if (row.length !== names.length)
      throw new Error(`${name} row ${i + 2}: ${row.length} fields, header has ${names.length}`);
    const record = Object.fromEntries(columns.map((c) => [c, row[names.indexOf(c)]]));
    // message is passed to the product exactly as typed; everything else is trimmed
    for (const c of columns) if (c !== "message") record[c] = record[c].trim();
    return record;
  });
}

export function loadCases(text) {
  const cases = readTable(text, CASE_COLUMNS, "cases");
  if (!cases.length) throw new Error("cases: no cases in file");
  const seen = new Set();
  cases.forEach((c, i) => {
    const fail = (why) => { throw new Error(`cases row ${i + 2} (id "${c.id}"): ${why}`); };
    if (!c.id || /[,\s]/.test(c.id)) fail("id must be non-empty with no commas or spaces");
    if (seen.has(c.id)) fail(`duplicate id ${c.id}`);
    seen.add(c.id);
    for (const k of ["collected_at", "source", "language", "message", "url"]) if (!c[k]) fail(`${k} is empty`);
    if (Number.isNaN(Date.parse(c.collected_at))) fail(`collected_at "${c.collected_at}" is not a date (use YYYY-MM-DD or ISO 8601)`);
    if (!LABELS.includes(c.label)) fail(`label must be ${LABELS.join(" or ")}, got "${c.label}"`);
    if (!c.message.includes(c.url)) fail("message must contain url exactly as written");
  });
  return cases;
}

// Tags live in notes, split by ";": "category=<name>" and a tag that starts with HARD.
export function caseTags(c) {
  const tags = String(c.notes ?? "").split(";").map((s) => s.trim());
  return {
    hard: tags.some((s) => /^HARD\b/.test(s)),
    category: tags.find((s) => s.startsWith("category="))?.slice(9).trim() || null,
  };
}

// Each legit case sits in one set. Bank rows stand apart and carry no pass mark: banks in
// Singapore stopped sending clickable links, so a warning on one is not clearly wrong.
export const LEGIT_SETS = ["ordinary", "hard", "bank"];
export function legitSet(c) {
  const { hard, category } = caseTags(c);
  return category === "bank" ? "bank" : hard ? "hard" : "ordinary";
}

// To add a hand-checked system, add one entry: result value -> outcome, per case label.
export const SYSTEMS = {
  scamshield: {
    scam: { scam: "caught", not_verified: "unresolved", looks_ok: "missed" },
    legit: { looks_ok: "correct", not_verified: "unresolved", scam: "false_alarm" },
  },
  gsb: {
    scam: { flagged: "caught", not_flagged: "unresolved" },
    legit: { flagged: "false_alarm", not_flagged: "correct" },
  },
};
const PRODUCT = {
  scam: { HIGH: "caught", MEDIUM: "caught", UNVERIFIED: "unresolved", LOW: "missed" },
  legit: { LOW: "correct", UNVERIFIED: "unresolved", HIGH: "false_alarm", MEDIUM: "false_alarm" },
};
const OUTCOMES = { scam: ["caught", "unresolved", "missed"], legit: ["correct", "unresolved", "false_alarm"] };

export function outcomeFor(system, label, value) {
  if (system !== "product" && value === "not_run") return "not_run";
  const map = (system === "product" ? PRODUCT : SYSTEMS[system])[label];
  return Object.hasOwn(map, value ?? "") ? map[value] : "no_result";
}

export function loadComparators(text, caseIds) {
  const rows = readTable(text, COMPARATOR_COLUMNS, "comparators");
  const seen = new Set();
  rows.forEach((r, i) => {
    const fail = (why) => { throw new Error(`comparators row ${i + 2} (id "${r.id}"): ${why}`); };
    if (!Object.hasOwn(SYSTEMS, r.system)) fail(`unknown system "${r.system}" (allowed: ${Object.keys(SYSTEMS).join(", ")})`);
    const allowed = [...new Set([...Object.keys(SYSTEMS[r.system].scam), ...Object.keys(SYSTEMS[r.system].legit), "not_run"])];
    if (!allowed.includes(r.result)) fail(`result "${r.result}" is not allowed for ${r.system} (allowed: ${allowed.join(", ")})`);
    if (caseIds && !caseIds.includes(r.id)) fail(`id ${r.id} is not in the cases file`);
    const key = `${r.id} ${r.system}`;
    if (seen.has(key)) fail(`duplicate row for ${r.system}`);
    seen.add(key);
  });
  return rows;
}

// A crash can leave a half-written last line; count bad lines instead of failing.
export function parseResults(text) {
  const results = [];
  let badLines = 0;
  for (const line of String(text).split("\n")) {
    if (!line.trim()) continue;
    try { results.push(JSON.parse(line)); } catch { badLines++; }
  }
  return { results, badLines };
}

export function wilson(successes, n, z = 1.959963984540054) {
  if (!n) return null;
  const p = successes / n, z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const scale = 1 + z2 / n;
  return { low: Math.max(0, (centre - margin) / scale), high: Math.min(1, (centre + margin) / scale) };
}

// Median averages the two middle values; other percentiles use nearest rank.
export function percentile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  if (p === 50) return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)];
}

function tallyGroup(cases, label, outcomeOf) {
  const outcomes = cases.filter((c) => c.label === label).map(outcomeOf);
  const count = (o) => outcomes.filter((x) => x === o).length;
  const scored = outcomes.filter((o) => OUTCOMES[label].includes(o)).length;
  return {
    total: outcomes.length, scored,
    no_result: count("no_result"), not_run: count("not_run"), missing: count("missing"),
    outcomes: Object.fromEntries(OUTCOMES[label].map((o) =>
      [o, { count: count(o), rate: scored ? count(o) / scored : null, ci: wilson(count(o), scored) }])),
  };
}

function scoreSystem(cases, outcomeOf) {
  const both = (list) => Object.fromEntries(LABELS.map((l) => [l, tallyGroup(list, l, outcomeOf)]));
  const languages = [...new Set(cases.map((c) => c.language))].sort();
  return { ...both(cases), by_language: Object.fromEntries(languages.map((lang) => [lang, both(cases.filter((c) => c.language === lang))])) };
}

const sameLink = (a, b) => {
  const norm = (u) => {
    try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).href.replace(/^http:/, "https:").replace(/\/$/, ""); }
    catch { return u; }
  };
  return norm(a) === norm(b);
};

export function scoreBench({ cases, results, comparators = [], runLabel }) {
  const forLabel = results.filter((r) => r.label === runLabel);
  const dryRun = forLabel.length > 0 && forLabel.every((r) => r.dry_run);
  const latest = new Map();
  for (const r of forLabel) if (dryRun || !r.dry_run) latest.set(r.id, r);

  const productOutcome = (c) => {
    const r = latest.get(c.id);
    return !r || r.error ? "no_result" : outcomeFor("product", c.label, r.risk);
  };
  const byKey = new Map(comparators.map((r) => [`${r.id} ${r.system}`, r.result]));
  const systems = { product: scoreSystem(cases, productOutcome) };
  for (const system of Object.keys(SYSTEMS)) {
    systems[system] = scoreSystem(cases, (c) => {
      const value = byKey.get(`${c.id} ${system}`);
      return value === undefined ? "missing" : outcomeFor(system, c.label, value);
    });
  }

  const notVerified = (label, good, key) => {
    const list = cases.filter((c) => c.label === label && byKey.get(`${c.id} scamshield`) === "not_verified");
    const hits = list.filter((c) => productOutcome(c) === good).length;
    return {
      total: list.length, [key]: hits,
      no_result: list.filter((c) => productOutcome(c) === "no_result").length,
      rate: list.length ? hits / list.length : null, ci: wilson(hits, list.length),
    };
  };
  const scored = cases.filter((c) => productOutcome(c) !== "no_result");
  const unverified = scored.filter((c) => latest.get(c.id).risk === "UNVERIFIED");
  const byCode = {};
  for (const c of unverified) {
    const code = latest.get(c.id).evidence_code ?? "none";
    byCode[code] = (byCode[code] ?? 0) + 1;
  }
  const durations = scored.map((c) => latest.get(c.id).duration_ms).filter(Number.isFinite);

  return {
    run_label: runLabel,
    dry_run: dryRun,
    cases: cases.length,
    scored: scored.length,
    systems,
    legit_sets: Object.fromEntries(LEGIT_SETS.map((set) =>
      [set, tallyGroup(cases.filter((c) => c.label === "legit" && legitSet(c) === set), "legit", productOutcome)])),
    head_to_head: {
      scam_not_verified: notVerified("scam", "caught", "product_caught"),
      legit_not_verified: notVerified("legit", "correct", "product_correct"),
      scam_called_low: cases.filter((c) => productOutcome(c) === "missed").map((c) => c.id),
      unverified: { count: unverified.length, by_evidence_code: byCode },
      duration_ms: { n: durations.length, median: percentile(durations, 50), p90: percentile(durations, 90) },
    },
    no_result: cases.filter((c) => productOutcome(c) === "no_result").map((c) => c.id),
    // the product picks its own link from the message; flag where that was not the case's url
    different_link_checked: scored.filter((c) => {
      const checked = latest.get(c.id).checked_url;
      return checked && !sameLink(checked, c.url);
    }).map((c) => c.id),
  };
}

const RULES = {
  max_scam_called_low: (s) => ({
    value: s.systems.product.scam.scored ? s.head_to_head.scam_called_low.length : null, max: true }),
  min_caught_of_scamshield_not_verified: (s) => ({ value: s.head_to_head.scam_not_verified.rate, max: false }),
  // caught = HIGH or MEDIUM; a scam link that could not be checked stays in the denominator
  min_scam_caught_rate: (s) => ({ value: s.systems.product.scam.outcomes.caught.rate, max: false }),
  max_false_alarm_rate_legit: (s) => ({ value: s.systems.product.legit.outcomes.false_alarm.rate, max: true }),
  max_false_alarm_rate_legit_ordinary: (s) => ({ value: s.legit_sets.ordinary.outcomes.false_alarm.rate, max: true }),
  max_false_alarm_rate_legit_hard: (s) => ({ value: s.legit_sets.hard.outcomes.false_alarm.rate, max: true }),
  max_unverified_rate: (s) => ({ value: s.scored ? s.head_to_head.unverified.count / s.scored : null, max: true }),
  max_no_result: (s) => ({ value: s.no_result.length, max: true }),
};

export function evaluateThresholds(score, thresholds) {
  const entries = Object.entries(thresholds ?? {});
  if (!entries.length) throw new Error("thresholds: no rules in file");
  return entries.map(([rule, limit]) => {
    if (!Object.hasOwn(RULES, rule)) throw new Error(`unknown threshold "${rule}" (allowed: ${Object.keys(RULES).join(", ")})`);
    if (typeof limit !== "number" || !Number.isFinite(limit)) throw new Error(`threshold ${rule} must be a number`);
    const { value, max } = RULES[rule](score);
    // a rule with nothing to measure fails: an empty run must not look like a pass
    const pass = value !== null && (max ? value <= limit : value >= limit);
    return { rule, limit, value, pass };
  });
}
