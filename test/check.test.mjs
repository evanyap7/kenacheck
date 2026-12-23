import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { check } from "../src/check.mjs";
import { sendToAlook } from "../src/alook.mjs";

// Every test stubs detonation and both models. Any real fetch is a failure.
const MSG = "Library notice: opening hours are here https://kenacheck-test.invalid/";
const SCAM = "SingPost: pay $1.99 urgently within 24 hours, enter OTP https://singpost-redelivery-sg.invalid/pay";
const good = { finalUrl: "https://kenacheck-test.invalid/", chain: [], status: 200, title: "Hours", inputs: [], forms: 0,
  text: "Hours Our library is open from 10am to 9pm daily. Books can be returned at any branch." };
const dead = { ...good, status: 0, title: "", text: "", unreachable: true, error: "timeout" };
const qwen = (risk, extra) => async () => ({ risk, score: 5, reasons: ["Looks fine to me"], tellAhMaEn: "No red flags found.", tellAhMaZh: "没有发现危险信号。", source: "Qwen Cloud (stub)", ...extra });
const nosana = (risk, score = 80) => async () => ({ risk, score, reason: "stub reason", source: "Nosana GPU (stub)" });
const none = async () => null;

async function run(message, page, q = none, n = none, opts = {}) {
  const saved = globalThis.fetch, calls = [];
  globalThis.fetch = async (...a) => { calls.push(a); throw new Error("no fetch expected"); };
  try {
    const r = await check(message, { notify: false, detonate: async () => ({ where: "stub", page }), models: { qwenVerdict: q, nosanaVerdict: n }, ...opts });
    return { r, calls };
  } finally { globalThis.fetch = saved; }
}
const unread = (r) => r.verdict.reasons.filter((x) => /could not read the page/i.test(x));

test("readable benign page stays LOW", async () => {
  for (const q of [qwen("LOW"), none]) {
    const { r } = await run(MSG, good, q);
    assert.equal(r.verdict.risk, "LOW");
    assert.equal(r.evidenceStatus.ok, true);
    assert.equal(unread(r).length, 0);
  }
});

test("unreadable evidence turns LOW into UNVERIFIED, whatever the models say", async () => {
  for (const page of [null, dead, { ...good, status: 404 }, { ...good, title: "", text: "" }])
    for (const [q, n] of [[qwen("LOW"), none], [qwen("LOW"), nosana("LOW")], [qwen("low"), none], [qwen(undefined), none], [none, none]]) {
      const { r } = await run(MSG, page, q, n);
      const v = r.verdict;
      assert.equal(v.risk, "UNVERIFIED");
      assert.equal(r.evidenceStatus.ok, false);
      assert.equal(unread(r).length, 1);
      assert.ok(!v.reasons.includes("Looks fine to me"));
      assert.match(v.tellAhMaEn, /could not open this link/i);
      assert.match(v.tellAhMaZh, /不要点/);
      assert.doesNotMatch(v.tellAhMaEn + v.tellAhMaZh + v.reasons.join(), /\bsafe\b|安全|no red flags|没有发现/i);
    }
});

test("a failed detonation is UNVERIFIED too", async () => {
  const { r } = await run(MSG, null, qwen("LOW"), none, { detonate: async () => { throw new Error("boom"); } });
  assert.equal(r.verdict.risk, "UNVERIFIED");
  assert.match(r.detonatedIn, /boom/);
});

test("HIGH and MEDIUM stay, with one extra reason", async () => {
  for (const risk of ["HIGH", "MEDIUM"]) {
    const { r } = await run(MSG, dead, qwen(risk, { reasons: ["Asks for OTP"], tellAhMaEn: "Do not click." }));
    assert.equal(r.verdict.risk, risk);
    assert.equal(r.verdict.reasons[0], "Asks for OTP");
    assert.equal(r.verdict.reasons.length, 2);
    assert.equal(unread(r).length, 1);
    assert.equal(r.verdict.tellAhMaEn, "Do not click.");
  }
  const { r } = await run(SCAM, null);
  assert.equal(r.verdict.risk, "HIGH", "rules alone still catch a damning message");
});

test("second opinion raises an unverified link, without keeping the LOW advice", async () => {
  for (const risk of ["MEDIUM", "HIGH"]) {
    const { r } = await run(MSG, dead, qwen("LOW"), nosana(risk));
    assert.equal(r.verdict.risk, risk);
    assert.equal(r.verdict.score, 80);
    assert.equal(unread(r).length, 1);
    assert.doesNotMatch(r.verdict.tellAhMaEn, /no red flags/i);
  }
});

test("second opinion raising a readable LOW replaces the reassuring advice", async () => {
  for (const risk of ["MEDIUM", "HIGH"]) {
    const { r } = await run(MSG, good, qwen("LOW"), nosana(risk));
    assert.equal(r.verdict.risk, risk);
    assert.equal(r.evidenceStatus.ok, true);
    assert.doesNotMatch(r.verdict.tellAhMaEn + r.verdict.tellAhMaZh, /no red flags|没有发现/i);
    assert.match(r.verdict.tellAhMaEn, /don't click/i);
    assert.match(r.verdict.tellAhMaZh, /不要点/);
  }
});

const apk = { ...good, finalUrl: "https://kenacheck-test.invalid/dl/SG-Parcel.apk", title: "", text: "", visibleInputs: 0,
  downloadAttempted: true, downloadName: "SG-Parcel.apk" };
const installerReasons = (r) => r.verdict.reasons.filter((x) => /app installer/.test(x));

test("a link that pushes an app installer is HIGH, whatever the models say", async () => {
  const warned = { tellAhMaEn: "Do not install this.", tellAhMaZh: "不要安装。" };
  for (const [q, n, advice] of [[qwen("LOW"), none], [qwen("LOW"), nosana("LOW")], [none, none],
    [qwen("MEDIUM", warned), none, /^Do not install/], [qwen("HIGH", warned), none, /^Do not install/]]) {
    const { r } = await run(MSG, apk, q, n);
    assert.equal(r.verdict.risk, "HIGH");
    assert.ok(r.verdict.score >= 50);
    assert.match(r.verdict.reasons[0], /app installer \(SG-Parcel\.apk\)/);
    assert.equal(installerReasons(r).length, 1);
    // reassuring advice is replaced; a model that already warned keeps its own words
    assert.match(r.verdict.tellAhMaEn, advice ?? /^Don't click/);
    assert.deepEqual([r.evidenceStatus.code, r.evidenceStatus.ok], ["download", false]);
    assert.equal(unread(r).length, 1);
  }
});

test("the installer is named from the link when the backend gives no name, and never carries markup", async () => {
  const noName = (await run(MSG, { ...apk, downloadName: undefined })).r;
  assert.match(noName.verdict.reasons[0], /app installer \(SG-Parcel\.apk\)/);
  const hostile = (await run(MSG, { ...apk, downloadName: '<img src=x onerror="alert(1)">.apk' })).r;
  assert.equal(hostile.verdict.risk, "HIGH");
  assert.doesNotMatch(hostile.verdict.reasons.join(" "), /[<>"=]/);
  // a plain fetch that got the file itself: binary body and an installer address
  const raw = (await run(MSG, { ...good, finalUrl: "https://kenacheck-test.invalid/app.APK?x=1", title: "", text: "PK\u0003\u0004\u0000 AndroidManifest.xml classes.dex" }, qwen("LOW"))).r;
  assert.equal(raw.verdict.risk, "HIGH");
  assert.equal(raw.evidenceStatus.code, "not_a_page");
});

test("other downloads, and pages that only mention an installer, are not scored as one", async () => {
  const pdf = (await run(MSG, { ...apk, finalUrl: "https://kenacheck-test.invalid/notice.pdf", downloadName: "notice.pdf" }, qwen("LOW"))).r;
  assert.equal(pdf.verdict.risk, "UNVERIFIED");
  assert.equal(pdf.evidenceStatus.code, "download");
  assert.equal(installerReasons(pdf).length, 0);
  const page = (await run(MSG, { ...good, finalUrl: "https://kenacheck-test.invalid/get/app.apk" }, qwen("LOW"))).r;
  assert.equal(page.verdict.risk, "LOW");
  assert.equal(installerReasons(page).length, 0);
});

test("models are told when the page was not read", async () => {
  const seen = [];
  const spy = async (a) => { seen.push(a.evidenceStatus); return null; };
  await run(MSG, dead, spy, spy);
  assert.deepEqual(seen.map((s) => s.code), ["unreachable", "unreachable"]);
});

test("notify false never posts to the chat room, default does", async () => {
  const saved = process.env.ALOOK_TRIGGER_URL;
  process.env.ALOOK_TRIGGER_URL = "https://alook.invalid/hook";
  try {
    const off = await run(MSG, good, qwen("LOW"));
    assert.equal(off.calls.length, 0);
    assert.deepEqual(off.r.alook, { sent: false, detail: "skipped" });
    const on = await run(MSG, good, qwen("LOW"), none, { notify: undefined });
    assert.equal(on.calls.length, 1);
  } finally { saved === undefined ? delete process.env.ALOOK_TRIGGER_URL : (process.env.ALOOK_TRIGGER_URL = saved); }
});

test("chat post does not dress UNVERIFIED up as a green low score", async () => {
  const savedUrl = process.env.ALOOK_TRIGGER_URL, savedFetch = globalThis.fetch;
  process.env.ALOOK_TRIGGER_URL = "https://alook.invalid/hook";
  let body;
  globalThis.fetch = async (_, init) => { body = JSON.parse(init.body); return new Response("ok"); };
  try {
    await sendToAlook({ message: "m", url: "https://kenacheck-test.invalid/", verdict: { risk: "UNVERIFIED", score: 5, reasons: [] },
      secondOpinion: { source: "s", risk: "LOW", reason: "no red flags found" } });
    assert.equal(body.risk, "UNVERIFIED");
    assert.match(body.text, /Could not check this link/);
    assert.doesNotMatch(body.text, /🟢|5\/100|no red flags/);
  } finally {
    globalThis.fetch = savedFetch;
    savedUrl === undefined ? delete process.env.ALOOK_TRIGGER_URL : (process.env.ALOOK_TRIGGER_URL = savedUrl);
  }
});

test("ran.detonation is true for any off-machine run and nothing else", async () => {
  for (const [where, page, detonation, daytona] of [
    ["Daytona sandbox (v2)", good, true, true], ["urlscan.io (sg)", good, true, false], ["E2B sandbox (SG)", dead, true, false],
    ["LOCAL (allowlisted/demo URL only)", good, false, false], ["NOT FETCHED (no key)", null, false, false],
    ["NOT SCANNED (dead domain)", dead, false, false], ["NOT READ (scan not finished)", null, false, false],
  ]) {
    const { r } = await run(MSG, null, none, none, { detonate: async () => ({ where, page }) });
    assert.deepEqual([r.ran.detonation, r.ran.daytona], [detonation, daytona], where);
  }
  const { r } = await run(MSG, null, none, none, { detonate: async () => { throw new Error("boom"); } });
  assert.equal(r.ran.detonation, false);
});

test("importing check.mjs opens no port and reads no .env", () => {
  const code = `import net from "node:net"; import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    net.Server.prototype.listen = () => { console.log("LISTEN"); process.exit(1); };
    const real = fs.readFileSync; fs.readFileSync = (p, ...a) => { if (String(p).includes(".env") || String(p).includes("public")) console.log("READ " + p); return real(p, ...a); };
    syncBuiltinESMExports();
    const m = await import(${JSON.stringify(new URL("../src/check.mjs", import.meta.url).href)}); console.log(typeof m.check);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "function");
});
