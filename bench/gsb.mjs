#!/usr/bin/env node
// Looks up each case url in Google Safe Browsing (v4 Lookup API) and writes the gsb rows
// of the comparators file. The url goes to Google as text. Nothing here ever opens it.
// https://developers.google.com/safe-browsing/v4/lookup-api
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadCases, loadComparators, writeCsv } from "./lib.mjs";
import { outPathAllowed } from "./run.mjs";

const ENDPOINT = "https://safebrowsing.googleapis.com/v4/threatMatches:find";
const THREATS = ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"];
const BATCH = 500; // the API takes up to 500 urls per request
const COLUMNS = ["id", "system", "result", "checked_at", "notes"];

// Returns Map(url -> threat types that matched). An empty list means no match, which is
// not the same as the link being fine.
export async function gsbLookup(urls, { key, fetch: get = globalThis.fetch } = {}) {
  if (!key) throw new Error("no GOOGLE_SAFE_BROWSING_API_KEY, nothing was looked up");
  const hits = new Map(urls.map((u) => [u, []]));
  for (let i = 0; i < urls.length; i += BATCH) {
    const res = await get(`${ENDPOINT}?key=${encodeURIComponent(key)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        client: { clientId: "link-check-bench", clientVersion: "1" },
        threatInfo: { threatTypes: THREATS, platformTypes: ["ANY_PLATFORM"], threatEntryTypes: ["URL"],
          threatEntries: urls.slice(i, i + BATCH).map((url) => ({ url })) },
      }),
    });
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new Error(`Safe Browsing answered HTTP ${res.status}: ${String(body?.error?.message ?? "no detail").replaceAll(key, "[key]").slice(0, 200)}`);
    for (const m of body?.matches ?? []) {
      const list = hits.get(m?.threat?.url);
      if (list && m.threatType && !list.includes(m.threatType)) list.push(String(m.threatType));
    }
  }
  return hits;
}

// Rewrites the gsb row of every case that was looked up. Rows of other systems are kept as they are.
export function mergeGsbRows({ existing = [], cases, hits, checkedAt }) {
  const looked = cases.filter((c) => hits.has(c.url));
  const ids = new Set(looked.map((c) => c.id));
  const kept = existing.filter((r) => !(r.system === "gsb" && ids.has(r.id)));
  return [...kept, ...looked.map((c) => {
    const types = hits.get(c.url);
    return { id: c.id, system: "gsb", result: types.length ? "flagged" : "not_flagged", checked_at: checkedAt, notes: types.join(" ") };
  })];
}

const USAGE = "Usage: node bench/gsb.mjs --cases <csv> --out <comparators csv> [--only id,id] [--force]";

async function main() {
  try {
    const { values: v } = parseArgs({ options: { cases: { type: "string" }, out: { type: "string" }, only: { type: "string" }, force: { type: "boolean" } } });
    if (!v.cases || !v.out) throw new Error(`--cases and --out are required\n${USAGE}`);
    if (!outPathAllowed(resolve(v.out), fileURLToPath(new URL("..", import.meta.url))))
      throw new Error("--out is inside this public repo but not under bench/data/, the only gitignored place for real results");
    (await import("../src/env.mjs")).loadEnv();
    const key = String(process.env.GOOGLE_SAFE_BROWSING_API_KEY ?? "").trim();
    if (!key) throw new Error("no GOOGLE_SAFE_BROWSING_API_KEY in the environment or .env, nothing was looked up");
    const cases = loadCases(readFileSync(v.cases, "utf8"));
    const only = v.only?.split(",").map((s) => s.trim()).filter(Boolean);
    const unknown = (only ?? []).filter((id) => !cases.some((c) => c.id === id));
    if (unknown.length) throw new Error(`--only: no such case id ${unknown.join(", ")}`);
    const existing = existsSync(v.out) ? loadComparators(readFileSync(v.out, "utf8"), cases.map((c) => c.id)) : [];
    // a case that already has a gsb answer is left alone, so a rerun only fills the gaps
    const done = new Set(existing.filter((r) => r.system === "gsb" && r.result !== "not_run").map((r) => r.id));
    const todo = cases.filter((c) => (!only || only.includes(c.id)) && (v.force || !done.has(c.id)));
    if (!todo.length) return console.log("Nothing to look up: every selected case already has a gsb row (use --force to redo).");
    const hits = await gsbLookup([...new Set(todo.map((c) => c.url))], { key });
    const rows = mergeGsbRows({ existing, cases: todo, hits, checkedAt: new Date().toISOString() });
    mkdirSync(dirname(resolve(v.out)), { recursive: true });
    writeFileSync(v.out, writeCsv(rows, COLUMNS));
    const flagged = todo.filter((c) => hits.get(c.url).length).map((c) => c.id);
    console.log(`Looked up ${todo.length} case(s): ${flagged.length} flagged${flagged.length ? ` (${flagged.join(", ")})` : ""}, ${todo.length - flagged.length} not flagged.`);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
