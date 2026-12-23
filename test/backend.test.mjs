import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { detonate, BACKENDS } from "../src/detonate.mjs";

const DEAD = "https://kenacheck-test.invalid/";
async function withEnv(env, fn) {
  const saved = Object.keys(env).map((k) => [k, process.env[k]]);
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try { return await fn(); }
  finally { for (const [k, v] of saved) v === undefined ? delete process.env[k] : (process.env[k] = v); }
}

test("unknown backend throws and fetches nothing, even for an allowlisted URL", async () => {
  let hits = 0;
  const srv = createServer((_, res) => { hits++; res.end("hi"); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    for (const name of ["nope", "toString"])
      for (const url of [DEAD, `http://127.0.0.1:${srv.address().port}/`])
        await withEnv({ DETONATION_BACKEND: name, DAYTONA_API_KEY: undefined }, () =>
          assert.rejects(detonate(url), (e) => e.message.includes(`Unknown DETONATION_BACKEND "${name}"`)));
    assert.equal(hits, 0);
  } finally { srv.close(); }
});

test("a registered backend is selected by name", async () => {
  BACKENDS.stub = async (url) => ({ where: "Stub", page: { finalUrl: url } });
  try {
    const r = await withEnv({ DETONATION_BACKEND: "stub" }, () => detonate(DEAD));
    assert.deepEqual(r, { where: "Stub", page: { finalUrl: DEAD } });
  } finally { delete BACKENDS.stub; }
});

test("explicit local backend still refuses a non-allowlisted link", async () => {
  const r = await withEnv({ DETONATION_BACKEND: "local", DAYTONA_API_KEY: "unused" }, () => detonate(DEAD));
  assert.equal(r.page, null);
  assert.ok(r.where.startsWith("NOT FETCHED"));
});

test("local path does not follow a redirect off the allowlist", async () => {
  const srv = createServer((_, res) => { res.writeHead(302, { location: DEAD }); res.end(); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const r = await withEnv({ DETONATION_BACKEND: undefined, DAYTONA_API_KEY: undefined }, () => detonate(`http://127.0.0.1:${srv.address().port}/`));
    assert.equal(r.page.unreachable, true);
    assert.match(r.page.error, /not on the local allowlist/);
    assert.equal(r.page.dns, undefined);
    assert.equal(r.page.finalUrl, DEAD);
  } finally { srv.close(); }
});
