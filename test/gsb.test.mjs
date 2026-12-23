import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadComparators, writeCsv } from "../bench/lib.mjs";
import { gsbLookup, mergeGsbRows } from "../bench/gsb.mjs";

// Every test stubs fetch. No request leaves this machine.
const KEY = "test-key-123";
const stub = (answer) => {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url: String(url), init }); return answer(calls.length, JSON.parse(init.body)); };
  return { fetch, calls };
};
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const A = "https://a.example.com/x", B = "https://b.example.com/y";

test("lookup posts the urls as text and reads matches", async () => {
  const { fetch, calls } = stub(() => json({ matches: [
    { threatType: "SOCIAL_ENGINEERING", threat: { url: A } }, { threatType: "MALWARE", threat: { url: A } }] }));
  const hits = await gsbLookup([A, B], { key: KEY, fetch });
  assert.deepEqual([hits.get(A), hits.get(B)], [["SOCIAL_ENGINEERING", "MALWARE"], []]);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(new URL(url).origin + new URL(url).pathname, "https://safebrowsing.googleapis.com/v4/threatMatches:find");
  assert.equal(new URL(url).searchParams.get("key"), KEY);
  assert.equal(init.method, "POST");
  const body = JSON.parse(init.body);
  assert.deepEqual(body.threatInfo.threatEntries, [{ url: A }, { url: B }]);
  assert.deepEqual(body.threatInfo.threatEntryTypes, ["URL"]);
  assert.ok(body.threatInfo.threatTypes.includes("SOCIAL_ENGINEERING"));
  assert.ok(body.client.clientId && body.client.clientVersion);
});

test("an empty answer means no match, and long lists go in batches of 500", async () => {
  const urls = Array.from({ length: 501 }, (_, i) => `https://h${i}.example.com/`);
  const { fetch, calls } = stub(() => json({}));
  const hits = await gsbLookup(urls, { key: KEY, fetch });
  assert.deepEqual(calls.map((c) => JSON.parse(c.init.body).threatInfo.threatEntries.length), [500, 1]);
  assert.equal(hits.size, 501);
  assert.ok([...hits.values()].every((v) => v.length === 0));
});

test("a refused request throws without leaking the key", async () => {
  const { fetch } = stub(() => json({ error: { message: `API key ${KEY} not valid` } }, 403));
  await assert.rejects(gsbLookup([A], { key: KEY, fetch }), (e) => /HTTP 403/.test(e.message) && !e.message.includes(KEY));
  await assert.rejects(gsbLookup([A], { key: "", fetch }), /GOOGLE_SAFE_BROWSING_API_KEY/);
});

test("rows merge into the comparators file without touching other systems", () => {
  const cases = [{ id: "s1", url: A }, { id: "s2", url: B }, { id: "l1", url: "https://c.example.com/" }];
  const existing = [
    { id: "s1", system: "scamshield", result: "not_verified", checked_at: "2026-01-01", notes: "" },
    { id: "s2", system: "gsb", result: "not_run", checked_at: "2026-01-01", notes: "" },
    { id: "l1", system: "gsb", result: "not_flagged", checked_at: "2026-01-01", notes: "old" },
  ];
  const hits = new Map([[A, ["SOCIAL_ENGINEERING"]], [B, []], ["https://c.example.com/", ["MALWARE"]]]);
  const at = "2026-12-23T12:00:00.000Z";
  const rows = mergeGsbRows({ existing, cases, hits, checkedAt: at });
  const find = (id, system) => rows.find((r) => r.id === id && r.system === system);
  assert.equal(find("s1", "scamshield").result, "not_verified");
  assert.deepEqual([find("s1", "gsb").result, find("s1", "gsb").notes, find("s1", "gsb").checked_at], ["flagged", "SOCIAL_ENGINEERING", at]);
  assert.equal(find("s2", "gsb").result, "not_flagged"); // not_run is replaced
  assert.equal(find("l1", "gsb").result, "flagged"); // every case in hits is rewritten
  assert.equal(rows.length, 4);
  // the result loads as a valid comparators file
  const text = writeCsv(rows, ["id", "system", "result", "checked_at", "notes"]);
  assert.equal(loadComparators(text, ["s1", "s2", "l1"]).length, 4);
});

test("CLI stops before any request when there is no key", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gsb-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = fileURLToPath(new URL("..", import.meta.url));
  writeFileSync(join(dir, "cases.csv"), "id,collected_at,source,label,language,message,url,notes\ns1,2026-01-01,test,scam,en,see https://a.example.com/x,https://a.example.com/x,\n");
  const env = { ...process.env, GOOGLE_SAFE_BROWSING_API_KEY: "" };
  const r = spawnSync(process.execPath, [join(root, "bench/gsb.mjs"), "--cases", join(dir, "cases.csv"), "--out", join(dir, "c.csv")], { encoding: "utf8", cwd: dir, env });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /GOOGLE_SAFE_BROWSING_API_KEY/);
});
