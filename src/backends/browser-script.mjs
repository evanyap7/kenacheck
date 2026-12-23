// Returns the script that runs INSIDE the sandbox: real Chromium with an iPhone profile.
// The link arrives as process.argv[2]. It only looks: no typing, clicking, submitting or saving.
// It prints exactly one JSON line in the evidence shape, whatever happens.
export const PLAYWRIGHT_DIR = "/opt/kenacheck"; // where sandbox/e2b/Dockerfile installs playwright

// Options exist for tests. None of them is the link.
export function browserScript({ playwrightDir = PLAYWRIGHT_DIR, ipLookup = "https://api.country.is/?fields=asn", control = "https://example.com/", capMs = 30000 } = {}) {
  return `const CONFIG = ${JSON.stringify({ playwrightDir, ipLookup, control, capMs })};\n` + String.raw`
import { createRequire } from "node:module";
import { lookup } from "node:dns/promises";
const target = String(process.argv[2] ?? "");
const deadline = Date.now() + CONFIG.capMs;
const left = (max) => Math.max(1, Math.min(max, deadline - Date.now() - 1000));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const out = { finalUrl: target, chain: [], status: 0, title: "", inputs: [], forms: 0, text: "", rendered: true };

let printed = false, browser;
const finish = () => {
  if (printed) return;
  printed = true;
  process.stdout.write(JSON.stringify(out) + "\n", () => process.exit(0));
};
const fail = (error) => { out.status = 0; out.unreachable = true; out.error = text(error, 200) || "unknown error"; };
setTimeout(() => { if (!printed) { fail("timeout: the page took longer than " + CONFIG.capMs / 1000 + " s"); finish(); } }, CONFIG.capMs);
process.on("uncaughtException", (e) => { if (!printed) { fail(e?.message ?? e); finish(); } });
process.on("unhandledRejection", (e) => { if (!printed) { fail(e?.message ?? e); finish(); } });

// Runs in the page. Counts what a person could see and lists it, never values.
const readFrame = () => {
  const seen = (el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.display !== "none" && s.visibility !== "hidden";
  };
  const inputs = [];
  let hidden = 0, passwords = 0;
  for (const el of document.querySelectorAll("input, textarea, select")) {
    const type = String(el.type || "").toLowerCase();
    if (["submit", "button", "reset", "image"].includes(type)) continue;
    if (type === "password") passwords++;
    if (type === "hidden" || !seen(el)) { hidden++; continue; }
    const auto = el.getAttribute("autocomplete") || "";
    inputs.push([type, el.getAttribute("name") || el.id, el.getAttribute("placeholder") || el.getAttribute("aria-label"), /^(on|off)$/i.test(auto) ? "" : auto]
      .filter(Boolean).join(" ").slice(0, 80));
  }
  return { title: document.title, text: (document.body ? document.body.innerText : "").slice(0, 5000), forms: document.querySelectorAll("form").length, inputs, hidden, passwords };
};
const ROBOT_FRAME = /recaptcha|hcaptcha|challenges\.cloudflare\.com|captcha/i;

async function read(page) {
  const main = await page.evaluate(readFrame);
  let inputs = main.inputs.map(String), hidden = main.hidden, passwords = main.passwords, forms = main.forms, words = main.text, framed = 0;
  for (const frame of page.frames().slice(0, 20)) {
    if (frame === page.mainFrame() || ROBOT_FRAME.test(frame.url())) continue;
    try {
      const box = await (await frame.frameElement()).boundingBox();
      const f = await Promise.race([frame.evaluate(readFrame), sleep(2000).then(() => null)]);
      if (!f) continue;
      const shown = box && box.width > 1 && box.height > 1;
      hidden += f.hidden + (shown ? 0 : f.inputs.length);
      if (!shown) continue;
      framed += f.inputs.length; passwords += f.passwords; forms += f.forms;
      inputs = inputs.concat(f.inputs.map((i) => "iframe: " + i));
      words += " " + f.text;
    } catch (e) {} // the frame went away
  }
  Object.assign(out, { title: text(main.title, 300), text: text(words, 1500), forms, inputs: inputs.slice(0, 30),
    visibleInputs: inputs.length, hiddenInputs: hidden, passwordFields: passwords, frameInputs: framed });
}

async function main() {
  // 1. Where are we looking from? Asked before the link is opened.
  try {
    const r = await (await fetch(CONFIG.ipLookup, { signal: AbortSignal.timeout(left(4000)) })).json();
    if (r.country) out.vantage = { ip: r.ip ?? null, country: String(r.country).toUpperCase(), asn: r.asn?.number ?? null, org: r.asn?.organization ?? null };
  } catch (e) {}
  if (!/^https?:\/\//i.test(target)) return fail("only http and https links are opened");

  // 2. Open it.
  const { chromium, devices } = createRequire(CONFIG.playwrightDir + "/package.json")("playwright");
  const start = (chromiumSandbox) => chromium.launch({ chromiumSandbox, timeout: left(10000) });
  // Chromium's own sandbox needs kernel support. The throwaway machine is the real boundary, so carry on without it, but say so.
  browser = await start(true).catch(() => { out.browserSandbox = false; return start(false); });
  const { defaultBrowserType, ...iphone } = devices["iPhone 17"];
  const context = await browser.newContext({ ...iphone, locale: "en-SG", timezoneId: "Asia/Singapore", acceptDownloads: false, serviceWorkers: "block", permissions: [] });
  await context.addInitScript(() => { window.open = () => null; });
  const page = await context.newPage();
  context.on("page", (p) => { if (p !== page) { out.popupsBlocked = (out.popupsBlocked ?? 0) + 1; p.close().catch(() => {}); } });
  page.on("download", (d) => { out.downloadAttempted = true; out.downloadName = text(d.suggestedFilename(), 120); d.cancel().catch(() => {}); });
  const isMain = (req) => { try { return req.isNavigationRequest() && req.frame() === page.mainFrame(); } catch (e) { return false; } };
  let last = null;
  page.on("response", (res) => { if (isMain(res.request())) { last = { url: res.url(), status: res.status() }; if (out.chain.length < 20) out.chain.push(last); } });
  page.on("requestfailed", (req) => { if (isMain(req) && !out.downloadAttempted && last?.url !== req.url() && out.chain.length < 20) out.chain.push({ url: req.url(), status: 0 }); });

  let error = "";
  try { await page.goto(target, { waitUntil: "domcontentloaded", timeout: left(15000) }); }
  catch (e) { error = String(e?.message ?? e).split("\n")[0]; }
  if (error && !last) return fail(/timeout/i.test(error) ? "timeout: " + error : error);

  // 3. Let scripts draw the page and move on, until the address stops changing.
  for (let i = 0, at = ""; i < 4 && at !== page.url(); i++) {
    at = page.url();
    await page.waitForLoadState("networkidle", { timeout: left(4000) }).catch(() => {});
    await sleep(left(1500));
  }
  for (let i = 0; ; i++) {
    try { await read(page); break; }
    catch (e) { if (i === 2) { error = error || String(e?.message ?? e); break; } await sleep(left(1000)); } // it navigated while being read
  }
  // A download or a failed later hop leaves about:blank or an error page: keep the last real address.
  const shown = page.url();
  out.finalUrl = /^https?:/i.test(shown) ? shown : (out.chain.at(-1)?.url ?? target);
  out.status = last?.status ?? 0;
  if (out.chain.at(-1)?.status === 0 && !out.downloadAttempted) fail(error || "the last hop did not load");
  else if (error && !out.downloadAttempted && !out.text && !out.visibleInputs) fail(error);
}

// Tell a dead domain apart from a sandbox that is not allowed onto the open web.
async function explain() {
  if (!/^https?:/i.test(target)) return;
  try {
    const host = new URL(out.chain.at(-1)?.url ?? target).hostname;
    try { out.dns = (await Promise.race([lookup(host, { all: true }), sleep(left(3000)).then(() => { throw new Error("dns timeout"); })])).map((a) => a.address).slice(0, 4); }
    catch (e) {
      out.dns = []; out.dnsError = text(e?.code ?? e, 60);
      if (e?.code === "ENOTFOUND" && out.vantage) out.error = "domain does not resolve (ENOTFOUND): the link is dead or was taken down";
    }
    if (out.vantage) return; // the lookup worked, so the open web is reachable
    await fetch(CONFIG.control, { signal: AbortSignal.timeout(left(4000)) }).catch(() => {
      out.networkRestricted = true;
      out.error = "the sandbox could not reach the open web at all (control fetch failed too)";
    });
  } catch (e) {}
}

try { await main(); } catch (e) { fail(String(e?.message ?? e).split("\n")[0]); }
if (out.unreachable && !printed) await explain();
finish();
`;
}
