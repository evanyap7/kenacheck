import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInE2B } from "../src/backends/e2b.mjs";
import { browserScript, PLAYWRIGHT_DIR } from "../src/backends/browser-script.mjs";
import { BACKENDS } from "../src/detonate.mjs";
import { evidenceStatus } from "../src/analyze.mjs";

const LINK = "https://parcel-fee.invalid/a?b=$(id)`id`'\";x";
const ENV = { E2B_API_KEY: "test-key", E2B_TEMPLATE: "kenacheck-browser" };
const PAGE = { finalUrl: LINK, chain: [{ url: LINK, status: 200 }], status: 200, title: "T", inputs: [], forms: 0,
  text: "Our library is open from 10am to 9pm on every day.", rendered: true, vantage: { ip: "203.0.113.5", country: "SG", org: "x" } };

function sdk({ create, write, run = async () => ({ stdout: `notice\n${JSON.stringify(PAGE)}\n`, stderr: "", exitCode: 0 }), kill = async () => true } = {}) {
  const log = [];
  const sandbox = {
    files: { write: async (...a) => { log.push(["write", ...a]); return write?.(...a); } },
    commands: { run: async (...a) => { log.push(["run", ...a]); return run(...a); } },
    kill: async () => { log.push(["kill"]); return kill(); },
  };
  const Sandbox = { create: async (...a) => { log.push(["create", ...a]); if (create) return create(...a); return sandbox; } };
  return { log, names: () => log.map((l) => l[0]), deps: { env: ENV, loadSdk: async () => ({ Sandbox }) } };
}

test("e2b is registered", () => assert.equal(typeof BACKENDS.e2b, "function"));

test("missing key, template or SDK is not fetched and starts nothing", async () => {
  for (const env of [{}, { E2B_API_KEY: "k" }, { E2B_TEMPLATE: "t" }]) {
    const r = await runInE2B(LINK, { env, loadSdk: async () => assert.fail("SDK must not load") });
    assert.equal(r.page, null);
    assert.match(r.where, /^NOT FETCHED \(no E2B_/);
  }
  const r = await runInE2B(LINK, { env: ENV, loadSdk: async () => { throw new Error("Cannot find package 'e2b'"); } });
  assert.equal(r.page, null);
  assert.match(r.where, /^NOT FETCHED.*e2b package/);
});

test("runs in a fresh sandbox, passes the URL as an argument, then kills it", async () => {
  const s = sdk();
  const r = await runInE2B(LINK, s.deps);
  assert.deepEqual(s.names(), ["create", "write", "run", "kill"]);
  const [, [, template, opts], [, path, script], [, cmd, run]] = [null, ...s.log];
  assert.equal(template, "kenacheck-browser");
  assert.equal(opts.apiKey, "test-key");
  assert.ok(opts.timeoutMs <= 120000);
  assert.equal(cmd, LINK, "the SDK appends this as the last argv entry");
  assert.deepEqual(run.shell, ["node", path], "no shell sees the URL");
  assert.ok(!script.includes("parcel-fee"));
  assert.doesNotMatch(JSON.stringify([script, run]), /test-key/);
  assert.match(r.where, /^E2B sandbox/);
  assert.deepEqual(r.page, PAGE);
  assert.equal(evidenceStatus(r).ok, true);
});

test("the SDK really builds argv that way", async () => {
  // Reads the installed SDK if there is one. Skips on machines without it.
  let src;
  try { src = readFileSync(new URL("../node_modules/e2b/dist/index.mjs", import.meta.url), "utf8"); } catch { return; }
  assert.match(src, /args: \[\.\.\.shellArgs, cmd\]/);
});

test("kills the sandbox when anything fails, and yields no page", async () => {
  for (const over of [
    { write: async () => { throw new Error("disk full"); } },
    { run: async () => { throw new Error("command timed out"); } },
    { run: async () => ({ stdout: "nothing useful", stderr: "", exitCode: 0 }) },
    { run: async () => ({ stdout: "{}", stderr: "", exitCode: 0 }) },
    { run: async () => { throw new Error("x"); }, kill: async () => { throw new Error("kill failed"); } },
  ]) {
    const s = sdk(over);
    await assert.rejects(runInE2B(LINK, s.deps), /^Error: E2B/);
    assert.equal(s.names().at(-1), "kill");
  }
});

test("a non-zero exit that still printed evidence is used", async () => {
  const s = sdk({ run: async () => { throw Object.assign(new Error("exit 1"), { exitCode: 1, stdout: JSON.stringify(PAGE) }); } });
  assert.deepEqual((await runInE2B(LINK, s.deps)).page, PAGE);
  assert.equal(s.names().at(-1), "kill");
});

test("a sandbox that never starts is not fetched, without leaking the key", async () => {
  const s = sdk({ create: async () => { throw new Error("401 for test-key"); } });
  const r = await runInE2B(LINK, s.deps);
  assert.equal(r.page, null);
  assert.match(r.where, /^NOT FETCHED/);
  assert.doesNotMatch(r.where, /test-key/);
});

test("browser script is valid, holds no URL, and never interacts", () => {
  const dir = mkdtempSync(join(tmpdir(), "kenacheck-"));
  try {
    const file = join(dir, "s.mjs"), code = browserScript();
    writeFileSync(file, code);
    const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(browserScript.length, 0, "takes no URL");
    assert.match(code, /process\.argv\[2\]/);
    assert.match(code, /acceptDownloads: false/);
    assert.doesNotMatch(code, /\.(click|fill|type|press|tap|check|submit|requestSubmit|dispatchEvent|grantPermissions|saveAs)\(/);
    assert.match(code, /devices\["iPhone/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("template pins the same Playwright in the image and the package, and does not run as root", () => {
  const d = readFileSync(new URL("../sandbox/e2b/Dockerfile", import.meta.url), "utf8");
  const image = d.match(/playwright:v([\d.]+)-/)[1], pkg = d.match(/playwright@([\d.]+)/)[1];
  assert.equal(image, pkg);
  assert.ok(d.includes(PLAYWRIGHT_DIR));
  assert.doesNotMatch(d, /^USER root/m);
});

// Runs the real script in a child process against a stand-in Playwright and a loopback IP lookup.
async function runScript(fake, url = "https://page.invalid/") {
  const dir = mkdtempSync(join(tmpdir(), "kenacheck-"));
  const srv = createServer((_, res) => res.end(JSON.stringify({ ip: "203.0.113.5", country: "SG", asn: { number: 64500, organization: "Example Net" } })));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const mod = join(dir, "node_modules", "playwright");
    mkdirSync(mod, { recursive: true });
    writeFileSync(join(dir, "package.json"), "{}");
    writeFileSync(join(mod, "index.js"), fake);
    const base = `http://127.0.0.1:${srv.address().port}/`;
    writeFileSync(join(dir, "s.mjs"), browserScript({ playwrightDir: dir, ipLookup: base, control: base, capMs: 3000 }));
    const child = spawn(process.execPath, [join(dir, "s.mjs"), url]);
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (err += d));
    await new Promise((r) => child.on("close", r));
    const lines = out.trim().split("\n");
    assert.equal(lines.length, 1, out + err);
    return JSON.parse(lines[0]);
  } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
}
const launch = (body) => `exports.devices = { "iPhone 17": {} }; exports.chromium = { launch: async () => { ${body} } };`;

test("browser script prints one evidence line on every failure", async () => {
  const cases = {
    "browser missing": launch(`throw new Error("no browser")`),
    "browser hangs": launch(`return new Promise(() => setInterval(() => {}, 1000))`),
    "playwright missing": `throw new Error("broken install")`,
  };
  for (const [name, fake] of Object.entries(cases)) {
    const p = await runScript(fake);
    assert.equal(p.unreachable, true, name);
    assert.equal(p.status, 0, name);
    assert.ok(p.error, name);
    assert.equal(p.rendered, true, name);
    assert.deepEqual(p.vantage, { ip: "203.0.113.5", country: "SG", asn: 64500, org: "Example Net" }, name);
    assert.equal(evidenceStatus({ page: p }).ok, false, name);
  }
  const p = await runScript(cases["browser missing"], "file:///etc/passwd");
  assert.match(p.error, /http/);
  assert.equal(p.unreachable, true);
});
