// E2B backend: one fresh sandbox per link, real Chromium inside it, killed afterwards.
// Checked against the e2b 2.68 types and https://docs.e2b.dev. The template is in sandbox/e2b.
import { browserScript } from "./browser-script.mjs";
import { lastJson, short } from "./shared.mjs";

const SCRIPT_PATH = "/home/user/detonate.mjs";

export async function runInE2B(url, deps = {}) {
  const { env = process.env, loadSdk = () => import("e2b") } = deps;
  const apiKey = String(env.E2B_API_KEY ?? "").trim(), template = String(env.E2B_TEMPLATE ?? "").trim();
  const clean = (e) => short(e).replaceAll(apiKey, "[key]");
  const no = (why) => ({ where: `NOT FETCHED (${why})`, page: null });
  if (!apiKey) return no("no E2B_API_KEY, refusing to open a suspicious link on this machine");
  if (!template) return no("no E2B_TEMPLATE, build the one in sandbox/e2b first");
  let Sandbox;
  try { ({ Sandbox } = await loadSdk()); }
  catch (e) { return no(`the e2b package did not load, run npm install: ${clean(e)}`); }

  let sandbox;
  try {
    // timeoutMs is E2B's own kill switch, in case this process dies before the finally below.
    sandbox = await Sandbox.create(template, { apiKey, timeoutMs: 90000, requestTimeoutMs: 20000, ...(env.E2B_DOMAIN && { domain: env.E2B_DOMAIN.trim() }) });
  } catch (e) { return no(`E2B could not start a sandbox: ${clean(e)}`); }
  try {
    await sandbox.files.write(SCRIPT_PATH, browserScript(), { requestTimeoutMs: 5000 });
    // With `shell` set, the SDK runs [...shell, command] directly, so the URL is one argv entry and no shell parses it.
    // Template ENV is not kept at run time, so the image's browser folder is named again here.
    let out;
    try { out = await sandbox.commands.run(url, { shell: ["node", SCRIPT_PATH], timeoutMs: 35000, envs: { PLAYWRIGHT_BROWSERS_PATH: "/ms-playwright" } }); }
    catch (e) { if (!e?.stdout) throw e; out = e; } // non-zero exit, but it may still have printed evidence
    const page = lastJson(out.stdout);
    if (!Array.isArray(page.chain)) throw new Error("unexpected output from the browser script");
    return { where: `E2B sandbox (${page.vantage?.country ?? "country unknown"})`, page };
  } catch (e) {
    throw new Error(`E2B sandbox gave no evidence: ${clean(e)}`);
  } finally { await Promise.resolve().then(() => sandbox.kill({ requestTimeoutMs: 5000 })).catch(() => {}); }
}
