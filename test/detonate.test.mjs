import { test } from "node:test";
import assert from "node:assert/strict";
import { detonationScript, detonate, runScriptLocally } from "../src/detonate.mjs";

// RFC 2606 reserved name: never resolves, so this never reaches a real host.
const DEAD = "https://kenacheck-test.invalid/";

test("unreachable host still yields one JSON evidence line", async () => {
  const page = await runScriptLocally(detonationScript(DEAD));
  assert.equal(page.unreachable, true);
  assert.equal(typeof page.error, "string");
  assert.ok(page.error.length > 0);
  assert.equal(page.status, 0);
  assert.equal(page.finalUrl, DEAD);
  assert.deepEqual(page.inputs, []);
  assert.equal(page.forms, 0);
  assert.equal(page.chain[0].url, DEAD);
});

test("no Daytona key: non-allowlisted host is NOT fetched", async () => {
  const saved = process.env.DAYTONA_API_KEY;
  delete process.env.DAYTONA_API_KEY;
  try {
    const r = await detonate(DEAD);
    assert.equal(r.page, null);
    assert.ok(r.where.startsWith("NOT FETCHED"));
  } finally {
    if (saved !== undefined) process.env.DAYTONA_API_KEY = saved;
  }
});

test("target URL is JSON-encoded and cannot break out of the script", () => {
  const evil = 'https://kenacheck-test.invalid/a"b`c${process.exit(1)}\\d\';x';
  const code = detonationScript(evil);
  assert.ok(code.includes(`const target = ${JSON.stringify(evil)};`));
  // The generated script must still parse as valid JS.
  assert.doesNotThrow(() => new Function("console", `return ${code}`));
  // Recover the literal and check it round-trips exactly.
  const m = code.match(/const target = (.*);\n/);
  assert.equal(JSON.parse(m[1]), evil);
});
