import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { runInUrlscan } from "../src/backends/urlscan.mjs";
import { extractPage } from "../src/backends/shared.mjs";
import { BACKENDS, detonationScript, runScriptLocally } from "../src/detonate.mjs";
import { evidenceStatus } from "../src/analyze.mjs";
import { check } from "../src/check.mjs";

// urlscan.io is always a stub here. The fixture follows the documented result format.
const LINK = "https://parcel-fee.invalid/go";
const ID = "0e37e828-a9d9-45c0-ac50-1ca579b86c72";
const KEY = { URLSCAN_API_KEY: "test-key" };
const RESULT = {
  task: { uuid: ID, url: LINK, visibility: "private" },
  page: { url: "https://pay.parcel-fee.invalid/login", status: "200", title: "SingPost", mimeType: "text/html", ip: "203.0.113.9", country: "RU", asn: "AS64500" },
  data: {
    redirects: [
      { from: LINK, to: "https://parcel-fee.invalid/start", status: 302 },
      { from: "https://parcel-fee.invalid/start", to: "https://pay.parcel-fee.invalid/login", initiator: "script" },
      { from: "https://pay.parcel-fee.invalid/login", to: "https://pay.parcel-fee.invalid/login", initiator: "script" },
    ],
    requests: [
      { request: { primaryRequest: true, request: { url: "https://parcel-fee.invalid/start" } }, response: { response: { url: "https://parcel-fee.invalid/start", status: 200 } } },
    ],
  },
  scanner: { country: "sg" },
  submitter: { country: "US" },
  labels: ["LEAKLABEL"],
  verdicts: { overall: { score: 100, malicious: true, brands: ["LEAKBRAND"], tags: ["LEAKTAG"] } },
};
const DOM = `<html><head><title>SingPost</title><style>.a{}</style></head><body><noscript>Please enable JavaScript</noscript>
<h1>Redelivery fee</h1><p>Your parcel is on hold. Enter your card details to pay $1.99 today.</p>
<form action="/x"><input type="hidden" name="user_csrf" value="1"><input name="cardnumber" id="cc" type="tel"><input type="password" name="pw"><input type="submit" value="Pay"></form>
<script>var LEAKSCRIPT = 1;</script></body></html>`;

const json = (body, status = 200, headers) => new Response(JSON.stringify(body), { status, headers });
const submitted = () => json({ message: "Submission successful", uuid: ID, visibility: "private", country: "sg" });

// Scripted urlscan. Every call is recorded, any host but urlscan.io is a failure, and time is fake.
function stub({ submit = submitted, results = [() => json(RESULT)], dom = () => new Response(DOM) } = {}) {
  const calls = []; let clock = 0, polls = 0;
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    assert.equal(u.host, "urlscan.io", "only urlscan.io may be contacted");
    calls.push({ url: u.href, init, at: clock });
    if (u.pathname === "/api/v1/scan") return submit();
    if (u.pathname.startsWith("/api/v1/result/")) return results[Math.min(polls++, results.length - 1)]();
    if (u.pathname.startsWith("/dom/")) return dom();
    throw new Error("unexpected path " + u.pathname);
  };
  return { calls, deps: { fetch, env: KEY, now: () => clock, sleep: async (ms) => { clock += ms; } } };
}
const scan = async (opts, env) => {
  const s = stub(opts);
  const r = await runInUrlscan(LINK, { ...s.deps, env: { ...KEY, ...env } });
  return { r, calls: s.calls, body: s.calls[0] && JSON.parse(s.calls[0].init.body) };
};
const rejected = (r) => {
  const s = evidenceStatus(r);
  assert.equal(s.ok, false, JSON.stringify(r));
  return s.code;
};

test("urlscan is registered", () => assert.equal(typeof BACKENDS.urlscan, "function"));

test("no key means no request at all", async () => {
  for (const key of [undefined, "", "  "]) {
    const { r, calls } = await scan({}, { URLSCAN_API_KEY: key });
    assert.equal(calls.length, 0);
    assert.equal(r.page, null);
    assert.match(r.where, /^NOT FETCHED \(no URLSCAN_API_KEY/);
  }
});

test("submission is always private, with country, iPhone user agent and key", async () => {
  const { body, calls } = await scan({}, { URLSCAN_VISIBILITY: "public", VISIBILITY: "public" });
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["API-Key"], "test-key");
  assert.equal(body.url, LINK);
  assert.equal(body.visibility, "private");
  assert.equal(body.country, "sg");
  assert.match(body.customagent, /iPhone.*Version\/\d+.*Safari/);
  assert.equal((await scan({}, { DETONATION_COUNTRY: "JP" })).body.country, "jp");
});

test("a malformed country is refused before any request", async () => {
  const { r, calls } = await scan({}, { DETONATION_COUNTRY: "Singapore" });
  assert.equal(calls.length, 0);
  assert.match(r.where, /^NOT FETCHED.*DETONATION_COUNTRY/);
});

test("pending then finished, polled with a growing wait", async () => {
  const pending = () => json({ message: "Scan is not finished yet", status: 404 }, 404);
  const { r, calls } = await scan({ results: [pending, pending, () => json({}, 502), () => json(RESULT)] });
  assert.equal(evidenceStatus(r).ok, true);
  const at = calls.filter((c) => c.url.includes("/result/")).map((c) => c.at);
  assert.equal(at.length, 4);
  assert.ok(at[0] >= 10000);
  assert.ok(at[3] - at[2] > at[1] - at[0]);
});

test("maps a finished scan to the evidence shape", async () => {
  const { r } = await scan();
  const p = r.page;
  assert.match(r.where, /^urlscan\.io/);
  assert.equal(p.finalUrl, "https://pay.parcel-fee.invalid/login");
  assert.equal(p.status, 200);
  assert.deepEqual(p.chain, [
    { url: LINK, status: 302 },
    { url: "https://parcel-fee.invalid/start", status: 200, via: "script" },
    { url: "https://pay.parcel-fee.invalid/login", status: 200 },
  ]);
  assert.equal(p.title, "SingPost");
  assert.match(p.text, /Enter your card details to pay \$1\.99/);
  assert.doesNotMatch(p.text, /LEAKSCRIPT|enable JavaScript/);
  assert.equal(p.forms, 1);
  assert.deepEqual([p.visibleInputs, p.hiddenInputs, p.passwordFields], [2, 1, 1]);
  for (const name of ["cardnumber", "password", "pw"]) assert.ok(p.inputs.includes(name), name);
  assert.ok(!p.inputs.includes("user_csrf"), "hidden fields are counted, not listed");
  assert.equal(p.rendered, true);
  assert.deepEqual(p.vantage, { country: "SG", ip: null, asn: null, org: null });
  assert.equal(p.scanId, ID);
  assert.equal(p.resultUrl, `https://urlscan.io/result/${ID}/`);
});

test("vantage is never taken from the site's server or the submitter", async () => {
  const noScanner = () => json({ ...RESULT, scanner: undefined });
  assert.equal((await scan({ results: [noScanner] })).r.page.vantage.country, "SG", "falls back to the country urlscan confirmed at submission");
  const { r } = await scan({ submit: () => json({ uuid: ID, visibility: "private" }), results: [noScanner] });
  assert.equal(r.page.vantage, undefined);
});

test("urlscan's own verdicts, labels and brands are not in the evidence", async () => {
  assert.doesNotMatch(JSON.stringify((await scan()).r), /LEAK|malicious/);
});

test("DNS failure at submission reads as a dead link, not as a scan", async () => {
  const { r } = await scan({ submit: () => json({ message: "DNS Error - Could not resolve domain", description: "The domain parcel-fee.invalid could not be resolved", status: 400 }, 400) });
  assert.equal(rejected(r), "unreachable");
  assert.match(r.page.error, /does not resolve/);
  assert.match(r.where, /^NOT SCANNED/);
});

test("quota, bad key and refusals are not fetched, with the reason", async () => {
  const quota = await scan({ submit: () => json({ message: "Rate limit for 'private' exceeded", status: 429 }, 429,
    { "X-Rate-Limit-Action": "private", "X-Rate-Limit-Window": "day", "X-Rate-Limit-Limit": "50", "X-Rate-Limit-Remaining": "0", "X-Rate-Limit-Reset-After": "3600" }) });
  assert.equal(rejected(quota.r), "not_fetched");
  assert.match(quota.r.where, /^NOT FETCHED \(urlscan\.io quota reached: private per day, limit 50, resets in 3600 s/);
  assert.equal(quota.calls.length, 1, "no retry against a spent quota");
  for (const [status, message, want] of [[401, "bad", /rejected the API key/], [403, "bad", /rejected the API key/], [400, "Scan prevented", /Scan prevented/], [500, "oops", /HTTP 500/]]) {
    const { r, calls } = await scan({ submit: () => json({ message }, status) });
    assert.equal(rejected(r), "not_fetched");
    assert.match(r.where, /^NOT FETCHED/);
    assert.match(r.where, want);
    assert.equal(calls.length, 1);
  }
});

test("non-JSON, network failure and a bad scan id are not fetched, without leaking the key", async () => {
  for (const submit of [() => new Response("<html>gateway</html>"), () => { throw new Error("socket closed for test-key"); }, () => json({ uuid: "../../evil" }), () => json(null)]) {
    const { r, calls } = await scan({ submit });
    assert.equal(rejected(r), "not_fetched");
    assert.match(r.where, /^NOT FETCHED/);
    assert.doesNotMatch(r.where, /test-key/);
    assert.equal(calls.length, 1);
  }
});

test("an unfinished, deleted or throttled scan is not read and stops in time", async () => {
  for (const [result, want] of [
    [() => json({}, 404), /had not finished/], [() => new Response("<html>"), /had not finished/], [() => json({}, 410), /deleted/],
    [() => json({}, 429, { "X-Rate-Limit-Reset-After": "9999" }), /quota reached/],
  ]) {
    const { r, calls } = await scan({ results: [result] });
    assert.equal(rejected(r), "not_fetched");
    assert.match(r.where, /^NOT READ/);
    assert.match(r.where, want);
    assert.match(r.where, new RegExp(ID));
    assert.ok(calls.at(-1).at <= 60000);
  }
});

test("a scan that could not load the page is unreachable", async () => {
  const failed = { ...RESULT, page: { url: LINK }, data: { requests: [{ request: { primaryRequest: true }, response: { failed: { errorText: "net::ERR_CONNECTION_REFUSED" } } }] } };
  const { r } = await scan({ results: [() => json(failed)], dom: () => new Response("", { status: 404 }) });
  assert.equal(rejected(r), "unreachable");
  assert.match(r.page.error, /ERR_CONNECTION_REFUSED/);
  assert.equal(r.page.status, 0);
});

test("a missing DOM snapshot is never read as a page", async () => {
  for (const dom of [() => new Response("", { status: 404 }), () => json({}, 429), () => { throw new Error("reset"); }]) {
    const { r } = await scan({ dom });
    assert.equal(rejected(r), "empty");
    assert.match(r.page.note, /snapshot/);
  }
});

test("redirects are followed inside urlscan.io only", async () => {
  const s = stub();
  const seen = [];
  const fetch = async (url, init) => {
    seen.push(url); assert.equal(init.redirect, "manual");
    if (String(url).includes("/dom/")) return new Response("", { status: 302, headers: { location: LINK } });
    return s.deps.fetch(url, init);
  };
  const r = await runInUrlscan(LINK, { ...s.deps, fetch });
  assert.equal(rejected(r), "empty");
  assert.ok(seen.every((u) => new URL(u).host === "urlscan.io"));
});

test("a scan urlscan did not keep private is called out", async () => {
  const { r } = await scan({ submit: () => json({ uuid: ID, visibility: "public" }) });
  assert.match(r.where, /WARNING.*public/);
});

test("extraction agrees with the in-sandbox script", async () => {
  const html = `<title>T one</title><style>p{}</style><p>Hello   there</p><form></form><FORM></FORM><input class="x" name="otp"><input placeholder="Card"><script>x()</script>`;
  const srv = createServer((_, res) => res.end(html));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const a = await runScriptLocally(detonationScript(`http://127.0.0.1:${srv.address().port}/`)), b = extractPage(html);
    for (const k of ["title", "text", "forms", "inputs"]) assert.deepEqual(b[k], a[k], k);
  } finally { srv.close(); }
});

test("models see the page but no third-party opinion or private scan link", async () => {
  const seen = [];
  const spy = async (a) => { seen.push(a); return null; };
  const s = stub();
  const detonate = async (u) => {
    const r = await runInUrlscan(u, s.deps);
    r.page.thirdParty = { score: 100, note: "LEAK card password otp" };
    r.page.inputs = []; r.page.text = "Our library is open from 10am to 9pm on every day of the week.";
    return r;
  };
  const r = await check(`hello ${LINK}`, { notify: false, detonate, models: { qwenVerdict: spy, nosanaVerdict: spy } });
  assert.equal(seen.length, 2);
  for (const a of seen) {
    assert.doesNotMatch(JSON.stringify(a), new RegExp(`LEAK|malicious|${ID}`));
    assert.match(a.evidence.text, /library/);
  }
  assert.doesNotMatch(r.verdict.reasons.join(), /card|OTP/);
  assert.equal(r.evidence.scanId, ID, "the caller still gets the scan link");
  assert.equal(r.ran.detonation, true);
  assert.equal(r.ran.daytona, false);
});
