# Benchmark harness

Compares this product with ScamShield (checked by hand) and Google Safe Browsing (looked up by `gsb.mjs`).

## Run

```
node bench/run.mjs --cases bench/data/cases.csv --out bench/data/results.jsonl --label run1 \
  [--delay-ms 2000] [--timeout-ms 120000] [--only id,id] [--force] [--dry-run]
node bench/score.mjs --cases bench/data/cases.csv --results bench/data/results.jsonl --label run1 \
  [--comparators bench/data/comparators.csv] [--thresholds bench/thresholds.json] [--json]
```

Safe Browsing rows are filled in by a lookup, which needs `GOOGLE_SAFE_BROWSING_API_KEY` in `.env`:

```
node bench/gsb.mjs --cases bench/data/cases.csv --out bench/data/comparators.csv [--only id,id] [--force]
```

It sends each case url to Google as text and never opens it. Rows of other systems are kept.
Google allows this API for non-commercial use only. Not yet run against the real service.

A case already recorded for a label is skipped, including one that ended in an error.
Retry it with `--only <id> --force`. The last line per case wins.
`--dry-run` uses a stub. Its lines are marked and never count as done for a real run.
`score.mjs` exits 1 if a threshold fails and 2 on bad input.

## Schemas

Cases: `id,collected_at,source,label,language,message,url,notes`.
`label` is `scam` or `legit`. `message` is the full forwarded text and must contain `url`.

Comparators: `id,system,result,checked_at,notes`.
`scamshield`: `scam`, `not_verified`, `looks_ok`, `not_run`. `gsb`: `flagged`, `not_flagged`, `not_run`.
To add a system, add one entry to `SYSTEMS` in `lib.mjs`.

## Outcomes

| System | Scam case | Legit case |
|---|---|---|
| Product | HIGH, MEDIUM caught; UNVERIFIED unresolved; LOW missed | LOW correct; UNVERIFIED unresolved; HIGH, MEDIUM false_alarm |
| ScamShield | scam caught; not_verified unresolved; looks_ok missed | looks_ok correct; not_verified unresolved; scam false_alarm |
| Safe Browsing | flagged caught; not_flagged unresolved | flagged false_alarm; not_flagged correct |

Errors and missing results are `no_result`. They are listed and left out of rate denominators,
but stay in the denominators of the two ScamShield head-to-head numbers.

## Thresholds

Rules: `max_scam_called_low` (count), `min_scam_caught_rate`, `min_caught_of_scamshield_not_verified`,
`max_false_alarm_rate_legit`, `max_false_alarm_rate_legit_ordinary`, `max_false_alarm_rate_legit_hard`,
`max_unverified_rate` (rates 0 to 1), `max_no_result` (count).
A rule with no data fails. An unknown rule name is an error. `thresholds.example.json` shows the format.

Legit cases are sorted into sets by tags in `notes`, split by `;`. `category=bank` is the bank set,
otherwise a tag starting with `HARD` is the hard set, otherwise ordinary. Bank rows are reported
but carry no pass mark: banks in Singapore stopped sending clickable links, so a warning on one
is not clearly wrong.

## Pass mark

Fixed on 2026-12-23, before any real link was run. It does not change after a run.

| Rule | Limit | File |
|---|---|---|
| Scam links the product called LOW | 0 | `thresholds.json` |
| Scam links caught (HIGH or MEDIUM) | at least 80% | `thresholds.json` |
| False alarms on ordinary legit cases | at most 10% | `thresholds.json` |
| False alarms on hard legit cases | at most 25% | `thresholds.json` |
| Cases returned as UNVERIFIED | at most 30% | `thresholds.json` |
| Cases with no result | 0 | `thresholds.json` |
| Scam links ScamShield left not verified that the product caught | at least 60% | `thresholds.scamshield.json` |

The last rule is scored only if GovTech permits the ScamShield comparison. Its terms of use do
not allow benchmarking, so no link goes through ScamShield without written permission.
A scam link that comes back UNVERIFIED counts against the 80%.

## Safety

- Real data goes in `bench/data/` only, which is gitignored. This repo is public, so a real
  run refuses any `--out` path inside the repo that is not under `bench/data/`.
- A case that takes longer than `--timeout-ms` is recorded as an error and the run moves on.
- Committed examples use `example.com`, `example.org` or `.invalid` names only.
- The harness makes no network requests. It calls `check(message, { notify: false })`.
