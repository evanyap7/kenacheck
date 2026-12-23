// Detonation: fetch the suspicious URL somewhere disposable (see BACKENDS below)
// and return evidence: redirect chain, title, form fields, visible text.
// Without DAYTONA_API_KEY we only fetch allowlisted demo/official URLs locally
// and label it clearly. We never fetch a real suspicious link on the host.
import { lastJson, short } from "./backends/shared.mjs";
import { runInUrlscan } from "./backends/urlscan.mjs";
import { runInE2B } from "./backends/e2b.mjs";

const SAFE_LOCAL = [/(^|\.)gov\.sg$/, /(^|\.)singpost\.com$/, /^localhost$/, /^127\.0\.0\.1$/];

// This script runs INSIDE the sandbox. Keep it dependency-free.
// It is a single async IIFE (no top-level await), so it works under
// `node --input-type=module -e`, plain CommonJS/ts codeRun, and the local
// `new Function` harness. Any network failure at any hop still prints ONE
// JSON line with the same shape plus { unreachable: true, error }.
// `allow` (local runs only): hosts the script may contact, checked at every redirect hop.
export function detonationScript(url, allow = null) {
  return `(async () => {
const target = ${JSON.stringify(url)};
const allow = ${allow ? `[${allow.join(", ")}]` : "null"};
const chain = [];
let current = target, res, html = "", error = "", refused = false;
try {
  for (let hop = 0; hop < 6; hop++) {
    if (allow && !allow.some((re) => re.test(new URL(current).hostname))) {
      refused = true; error = "redirects to a host that is not on the local allowlist, not fetched on this machine";
      chain.push({ url: current, status: 0 });
      break;
    }
    try {
      res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(8000),
        headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" } });
    } catch (e) {
      const err = Object(e);
      const cause = Object(err.cause);
      error = [err.name === "TimeoutError" ? "timeout" : String(err.message || e), cause.code || cause.message]
        .filter(Boolean).join(": ").slice(0, 200);
      chain.push({ url: current, status: 0 });
      break;
    }
    chain.push({ url: current, status: res.status });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) { current = new URL(loc, current).href; continue; }
    break;
  }
  if (!error && res) html = (await res.text()).slice(0, 200000);
} catch (e) {
  error = error || String(Object(e).message || e).slice(0, 200);
}
const pick = (re) => [...html.matchAll(re)].map(m => m[1]).filter(Boolean);
const inputs = pick(/<input[^>]*(?:name|placeholder|type|id)\\s*=\\s*["']([^"']+)["']/gi).slice(0, 30);
const title = (html.match(/<title[^>]*>([^<]*)<\\/title>/i) || [])[1] || "";
const text = html.replace(/<script[\\s\\S]*?<\\/script>/gi, " ").replace(/<style[\\s\\S]*?<\\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/\\s+/g, " ").trim().slice(0, 1500);
const out = { finalUrl: current, chain, status: error ? 0 : (res ? res.status : 0), title, inputs,
  forms: (html.match(/<form/gi) || []).length, text };
if (error) {
  out.unreachable = true; out.error = error;
  // Tell a dead domain apart from a sandbox that is not allowed onto the open web.
  if (!refused) try {
    const dns = await import("node:dns/promises");
    try { out.dns = (await dns.lookup(new URL(current).hostname, { all: true })).map((a) => a.address).slice(0, 4); }
    catch (e) { out.dns = []; out.dnsError = String(Object(e).code || e).slice(0, 60); }
    if (out.dns.length) {
      try { await fetch("https://example.com", { signal: AbortSignal.timeout(5000) }); }
      catch (e) {
        out.networkRestricted = true;
        out.error = "sandbox network policy blocked the page fetch; domain resolves to " + out.dns.join(", ");
        out.note = "The sandbox could not reach the open web at all (control fetch failed too). This is a sandbox limit and says nothing about whether the site is safe.";
      }
    } else {
      out.error = "domain does not resolve (" + out.dnsError + "): the link is dead or was taken down";
    }
  } catch (e) {}
}
console.log(JSON.stringify(out));
})().catch((e) => { console.log(JSON.stringify({ finalUrl: ${JSON.stringify(url)}, chain: [], status: 0, title: "",
  inputs: [], forms: 0, text: "", unreachable: true, error: String(e).slice(0, 200) })); });
`;
}

// Python fallback for sandbox images without node. Target URL comes in as
// sys.argv[1] (argv exec, no shell), so it never touches the code string.
export const PY_SCRIPT = String.raw`import json,re,sys,urllib.request as U,urllib.error as E,urllib.parse as P
class N(U.HTTPRedirectHandler):
    def redirect_request(self,*a,**k): return None
o=U.build_opener(N); cur=sys.argv[1]; chain=[]; st=0; html=""; err=""
try:
    for _ in range(6):
        try: r=o.open(U.Request(cur,headers={"User-Agent":"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"}),timeout=8)
        except E.HTTPError as h: r=h
        st=r.getcode(); chain.append({"url":cur,"status":st}); loc=r.headers.get("Location")
        if 300<=st<400 and loc: cur=P.urljoin(cur,loc); continue
        html=r.read(200000).decode("utf-8","replace"); break
except Exception as e:
    err=(type(e).__name__+": "+str(getattr(e,"reason",e)))[:200]; chain.append({"url":cur,"status":0}); st=0
inputs=[m for m in re.findall(r"<input[^>]*(?:name|placeholder|type|id)\s*=\s*[\"']([^\"']+)[\"']",html,re.I) if m][:30]
t=re.search(r"<title[^>]*>([^<]*)</title>",html,re.I)
txt=re.sub(r"<style[\s\S]*?</style>"," ",re.sub(r"<script[\s\S]*?</script>"," ",html,flags=re.I),flags=re.I)
txt=re.sub(r"\s+"," ",re.sub(r"<[^>]+>"," ",txt)).strip()[:1500]
d={"finalUrl":cur,"chain":chain,"status":st,"title":t.group(1) if t else "","inputs":inputs,"forms":len(re.findall(r"<form",html,re.I)),"text":txt}
if err: d["unreachable"]=True; d["error"]=err
print(json.dumps(d))
`;

// Runs the sandbox script in-process with a captured console. Used only for
// allowlisted URLs (and by tests against a reserved .invalid name).
export async function runScriptLocally(code) {
  const logs = [];
  const fn = new Function("console", `return ${code}`);
  await fn({ log: (s) => logs.push(s) });
  return JSON.parse(logs[0]);
}

async function runLocally(url) {
  const host = new URL(url).hostname;
  if (!SAFE_LOCAL.some((re) => re.test(host))) {
    return { where: "NOT FETCHED (no Daytona key, refusing to open a suspicious link on this machine)",
             page: null };
  }
  // Same evidence shape, gathered locally only because the target is allowlisted/demo.
  return { where: "LOCAL (allowlisted/demo URL only, set DAYTONA_API_KEY for real detonation)",
           page: await runScriptLocally(detonationScript(url, SAFE_LOCAL)) };
}

async function runInDaytona(url) {
  const { Daytona } = await import("@daytona/sdk");
  const daytona = new Daytona(); // reads DAYTONA_API_KEY (or DAYTONA_JWT_TOKEN)
  const code = detonationScript(url);
  const opts = { executionTimeoutSeconds: 30, timeoutSeconds: 40 };
  let v2reason;
  // Preferred: v2 sandbox + argv exec (checked against @daytona/sdk 2.17 types:
  // exec(ProcessCommand, RunOptions) -> ProcessResult { stdout, stderr, output, exitCode }).
  try {
    const sandbox = await daytona.v2.create({ waitSeconds: 60 });
    try {
      const res = await sandbox.exec({ argv: ["node", "--input-type=module", "-e", code] }, opts);
      const out = res.stdout || res.output || "";
      if (out.trim()) return { where: "Daytona sandbox (v2)", page: lastJson(out) };
      const noNode = res.exitCode === 127 || /not found|no such file/i.test(res.stderr ?? "");
      if (!noNode) throw new Error(`no output (exit ${res.exitCode}): ${res.stderr ?? ""}`);
      const py = await sandbox.exec({ argv: ["python3", "-c", PY_SCRIPT, url] }, opts);
      const pyOut = py.stdout || py.output || "";
      if (!pyOut.trim()) throw new Error(`node missing, python3 no output (exit ${py.exitCode}): ${py.stderr ?? ""}`);
      return { where: "Daytona sandbox (v2, python)", page: lastJson(pyOut) };
    } finally { await sandbox.delete().catch(() => {}); }
  } catch (e) { v2reason = short(e); }
  // Fallback: v0 codeRun path (v0 Sandbox.process.codeRun -> ExecuteResponse { exitCode, result }).
  try {
    const sandbox = await daytona.v0.create({ language: "typescript" });
    try {
      const res = await sandbox.process.codeRun(code);
      if (!String(res?.result ?? "").trim()) throw new Error(`no output (exit ${res?.exitCode})`);
      return { where: "Daytona sandbox", page: lastJson(res.result) };
    } finally { await Promise.resolve().then(() => sandbox.delete()).catch(() => {}); }
  } catch (e) {
    throw new Error(`Detonation failed. v2: ${v2reason}; v0: ${short(e)}`);
  }
}

// Backend registry. A backend is (url) => Promise<{ where, page }>, page having the evidence
// shape printed by detonationScript (or null when nothing was fetched). To add one, write the
// adapter, add it here, and set DETONATION_BACKEND to its name.
export const BACKENDS = { daytona: runInDaytona, urlscan: (url) => runInUrlscan(url), e2b: (url) => runInE2B(url), local: runLocally };

export async function detonate(url) {
  const name = process.env.DETONATION_BACKEND || (process.env.DAYTONA_API_KEY ? "daytona" : "local");
  // Never fall back on a typo: the link must not end up somewhere nobody chose.
  if (!Object.hasOwn(BACKENDS, name)) throw new Error(`Unknown DETONATION_BACKEND "${name}". Known backends: ${Object.keys(BACKENDS).join(", ")}. Nothing was fetched.`);
  return BACKENDS[name](url);
}
