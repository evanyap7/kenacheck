import { test } from "node:test";
import assert from "node:assert/strict";
import { evidenceStatus } from "../src/analyze.mjs";

const URL_ = "https://kenacheck-test.invalid/";
const base = { finalUrl: URL_, chain: [{ url: URL_, status: 200 }], status: 200, title: "Opening hours", inputs: [], forms: 0,
  text: "Opening hours Our library is open from 10am to 9pm daily. Books can be returned at any branch." };
const status = (over) => evidenceStatus({ where: "stub", page: { ...base, ...over } });

const cases = {
  network_restricted: [{ status: 0, text: "", unreachable: true, networkRestricted: true }],
  unreachable: [{ status: 0, text: "", unreachable: true, error: "domain does not resolve" }],
  http_error: [{ status: 0 }, { status: 403 }, { status: 404 }, { status: 503 }, { status: undefined }, { status: null }],
  incomplete: [{ status: 302, text: "", chain: Array.from({ length: 6 }, () => ({ url: URL_, status: 302 })) }],
  challenge: [
    { title: "Just a moment...", text: "Just a moment... Enable JavaScript and cookies to continue" },
    { title: "Attention Required! | Cloudflare", text: "Attention Required! | Cloudflare Sorry, you have been blocked" },
    { title: "", text: "Checking your browser before accessing the site. This may take a few seconds." },
    { title: "Security", text: "Security Please verify you are human by completing the action below.", inputs: ["cf-turnstile-response"], forms: 1 },
    { title: "", text: "Please complete the CAPTCHA to continue", inputs: ["captcha"], forms: 1 },
    { title: "", text: "请完成人机验证后继续访问" },
    { title: "App", text: "App You need to enable JavaScript to run this app." },
    { title: "", text: "Redirecting you now, please click here if nothing happens" },
  ],
  error_page: [
    { title: "404 Not Found", text: "404 Not Found The requested URL was not found on this server. nginx" },
    { title: "", text: "Access denied. You do not have permission to view this resource." },
  ],
  not_a_page: [{ title: "", text: "PK\u0003\u0004\u0000\u0000 AndroidManifest.xml classes.dex resources.arsc" }],
  download: [{ title: "", text: "", visibleInputs: 0, downloadAttempted: true }, { title: "", text: "", downloadAttempted: true, downloadName: "x.apk" }],
  empty: [
    { title: "", text: "" }, { title: "", text: " . . . " }, { title: "", text: "Loading..." },
    { title: "SingPost Parcel Redelivery Service", text: "SingPost Parcel Redelivery Service" },
    { title: undefined, text: undefined, inputs: undefined, forms: undefined },
  ],
};

for (const [code, pages] of Object.entries(cases)) test(`evidenceStatus: ${code}`, () => {
  for (const p of pages) {
    const s = status(p);
    assert.equal(s.code, code, JSON.stringify(p));
    assert.equal(s.ok, false);
    assert.match(s.reason, /^[A-Z].+\.$/);
    assert.doesNotMatch(s.reason, /\bsafe\b/i);
  }
});

test("evidenceStatus: not_fetched when there is no page object", () => {
  for (const d of [undefined, null, {}, { page: null }, { page: "html" }]) assert.equal(evidenceStatus(d).code, "not_fetched");
});

test("evidenceStatus: real pages are ok", () => {
  const long = "Our branches are open daily and you can return books at any of them. ".repeat(12);
  for (const p of [
    {},
    { title: "Login", text: "Login", inputs: ["password"], forms: 1 },
    // Mentions of these words on a real page are not a wall.
    { title: "Sign in", text: "Sign in This site is protected by reCAPTCHA. Verify you are human.", inputs: ["email", "password"], forms: 1 },
    { title: "Help", text: `Help ${long} Please enable JavaScript. Page not found? Solve the CAPTCHA to continue.` },
  ]) assert.deepEqual([status(p).ok, status(p).code], [true, "ok"], JSON.stringify(p));
});

const withVantage = (required, over) => {
  const saved = process.env.REQUIRED_VANTAGE;
  required === undefined ? delete process.env.REQUIRED_VANTAGE : (process.env.REQUIRED_VANTAGE = required);
  try { return status(over); }
  finally { saved === undefined ? delete process.env.REQUIRED_VANTAGE : (process.env.REQUIRED_VANTAGE = saved); }
};

test("evidenceStatus: wrong_vantage", () => {
  const s = withVantage("SG", { vantage: { country: "DE" } });
  assert.deepEqual([s.ok, s.code], [false, "wrong_vantage"]);
  assert.match(s.reason, /^[A-Z].+\.$/);
  assert.doesNotMatch(s.reason, /\bsafe\b/i);
  // A dead page seen from the wrong place says nothing about the right place.
  assert.equal(withVantage("SG", { vantage: { country: "DE" }, status: 0, unreachable: true }).code, "wrong_vantage");
  assert.equal(withVantage("sg", { vantage: { country: "SG" } }).code, "ok");
  assert.equal(withVantage("SG", { vantage: { country: "sg" } }).code, "ok");
  for (const required of [undefined, "", " "]) assert.equal(withVantage(required, { vantage: { country: "DE" } }).code, "ok");
  for (const over of [{}, { vantage: null }, { vantage: { country: null } }, { vantage: {} }]) assert.equal(withVantage("SG", over).code, "ok");
});

test("evidenceStatus: hidden inputs alone are not a page that was read", () => {
  const blank = { title: "Login", text: "Login", forms: 1, inputs: ["csrf_token"], rendered: true };
  assert.equal(status({ ...blank, visibleInputs: 0, hiddenInputs: 1 }).code, "empty");
  assert.equal(status({ ...blank, inputs: [], visibleInputs: 0, hiddenInputs: 3 }).code, "empty");
  assert.equal(status({ ...blank, inputs: ["password"], visibleInputs: 1, hiddenInputs: 1 }).code, "ok");
  assert.equal(status({ visibleInputs: 0, hiddenInputs: 2 }).code, "ok", "real text still counts");
  assert.equal(status({ ...blank, rendered: undefined }).code, "ok", "old evidence without the counts is unchanged");
});
