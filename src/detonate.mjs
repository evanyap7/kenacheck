// Detonation: fetch the suspicious URL somewhere disposable (Daytona sandbox)
// and return evidence — redirect chain, title, form fields, visible text.
// Without DAYTONA_API_KEY we only fetch allowlisted demo/official URLs locally
// and label it clearly. We never fetch a real suspicious link on the host.
const SAFE_LOCAL = [/(^|\.)gov\.sg$/, /(^|\.)singpost\.com$/, /^localhost$/, /^127\.0\.0\.1$/];

// This script runs INSIDE the sandbox. Keep it dependency-free.
export function detonationScript(url) {
  return `
const target = ${JSON.stringify(url)};
const chain = [];
let current = target, res;
for (let hop = 0; hop < 6; hop++) {
  res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(8000),
    headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" } });
  chain.push({ url: current, status: res.status });
  const loc = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && loc) { current = new URL(loc, current).href; continue; }
  break;
}
const html = (await res.text()).slice(0, 200000);
const pick = (re) => [...html.matchAll(re)].map(m => m[1]).filter(Boolean);
const inputs = pick(/<input[^>]*(?:name|placeholder|type|id)\\s*=\\s*["']([^"']+)["']/gi).slice(0, 30);
const title = (html.match(/<title[^>]*>([^<]*)<\\/title>/i) ?? [])[1] ?? "";
const text = html.replace(/<script[\\s\\S]*?<\\/script>/gi, " ").replace(/<style[\\s\\S]*?<\\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/\\s+/g, " ").trim().slice(0, 1500);
console.log(JSON.stringify({ finalUrl: current, chain, status: res.status, title, inputs,
  forms: (html.match(/<form/gi) ?? []).length, text }));
`;
}

async function runLocally(url) {
  const host = new URL(url).hostname;
  if (!SAFE_LOCAL.some((re) => re.test(host))) {
    return { where: "NOT FETCHED (no Daytona key — refusing to open a suspicious link on this machine)",
             page: null };
  }
  // Same evidence shape, gathered locally only because the target is allowlisted/demo.
  const fn = new Function(`return (async () => { const logs=[]; const console={log:(s)=>logs.push(s)}; ${detonationScript(url)} return logs[0]; })()`);
  return { where: "LOCAL (allowlisted/demo URL only — set DAYTONA_API_KEY for real detonation)",
           page: JSON.parse(await fn()) };
}

export async function detonate(url) {
  if (!process.env.DAYTONA_API_KEY) return runLocally(url);
  const { Daytona } = await import("@daytona/sdk");
  const daytona = new Daytona();
  const code = detonationScript(url);
  // Preferred: v2 sandbox + argv exec (verified against @daytona/sdk 2.17 types).
  try {
    const sandbox = await daytona.v2.create({ waitSeconds: 60 });
    try {
      const res = await sandbox.exec({ argv: ["node", "--input-type=module", "-e", code] },
        { executionTimeoutSeconds: 30, timeoutSeconds: 40 });
      const out = res.stdout ?? res.output ?? "";
      if (!out.trim()) throw new Error(`sandbox produced no output (exit ${res.exitCode}): ${(res.stderr ?? "").slice(0, 200)}`);
      return { where: "Daytona sandbox (v2)", page: JSON.parse(out.trim().split("\n").pop()) };
    } finally { await sandbox.delete().catch(() => {}); }
  } catch (v2err) {
    // Fallback: v0 codeRun path.
    try {
      const sandbox = await daytona.v0.create({ language: "typescript" });
      try {
        const res = await sandbox.process.codeRun(code);
        const out = res.result ?? String(res);
        return { where: "Daytona sandbox (v0 fallback)", page: JSON.parse(out.trim().split("\n").pop()) };
      } finally { await (sandbox.delete?.() ?? daytona.v0.delete?.(sandbox)); }
    } catch { throw v2err; }
  }
}
