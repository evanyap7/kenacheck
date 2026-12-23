// urlscan.io backend: their browser opens the link, we only ever talk to urlscan.io.
// API reference: https://docs.urlscan.io/apis/urlscan-openapi/scanning
import { extractPage, short } from "./shared.mjs";

const BASE = "https://urlscan.io";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1";
const TOTAL_MS = 60000; // whole backend, so a check still fits its callers' time limits
const REQUEST_MS = 10000;
const FIRST_POLL_MS = 10000; // urlscan asks for at least 10 s before the first poll
const MAX_WAIT_MS = 8000;

const quotaText = (res) => {
  const h = (n) => res.headers.get(`X-Rate-Limit-${n}`);
  return ["urlscan.io quota reached" + (h("Action") ? `: ${h("Action")} per ${h("Window") ?? "window"}` : ""),
    h("Limit") && `limit ${h("Limit")}`, h("Reset-After") && `resets in ${h("Reset-After")} s`].filter(Boolean).join(", ");
};

export async function runInUrlscan(url, deps = {}) {
  const { fetch: get = globalThis.fetch, env = process.env, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = deps;
  const key = String(env.URLSCAN_API_KEY ?? "").trim();
  const no = (label, why) => ({ where: `${label} (${String(why).replaceAll(key || "\0", "[key]")})`, page: null });
  if (!key) return no("NOT FETCHED", "no URLSCAN_API_KEY, refusing to open a suspicious link on this machine");
  const country = String(env.DETONATION_COUNTRY || "sg").trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(country)) return no("NOT FETCHED", "DETONATION_COUNTRY must be a two-letter country code such as sg");

  const deadline = now() + TOTAL_MS, left = () => deadline - now();
  // Redirects are followed by hand and only inside urlscan.io, so no answer can send us to the link itself.
  const api = async (path, init = {}) => {
    let at = BASE + path;
    for (let hop = 0; hop < 4; hop++) {
      const res = await get(at, { ...init, redirect: "manual", signal: AbortSignal.timeout(Math.max(1, Math.min(REQUEST_MS, left()))),
        headers: { "API-Key": key, "User-Agent": "url-checker/1.0", ...init.headers } });
      const to = res.status >= 300 && res.status < 400 && res.headers.get("location");
      if (!to) return res;
      const next = new URL(to, at);
      if (next.origin !== BASE || init.method === "POST") throw new Error("unexpected redirect from urlscan.io");
      at = next.href;
    }
    throw new Error("too many redirects from urlscan.io");
  };
  const body = async (res) => { try { return await res.json(); } catch { return null; } };

  // 1. Submit. Private is fixed on purpose: a forwarded link can carry the victim's own token.
  let sub, res;
  try {
    res = await api("/api/v1/scan", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, visibility: "private", country, customagent: IPHONE_UA }) });
    sub = await body(res);
  } catch (e) { return no("NOT FETCHED", `could not submit to urlscan.io: ${short(e)}`); }
  if (res.status === 429) return no("NOT FETCHED", quotaText(res));
  if (res.status === 401 || res.status === 403) return no("NOT FETCHED", `urlscan.io rejected the API key or this kind of scan, HTTP ${res.status}: ${short(sub?.message ?? "no detail")}`);
  if (!res.ok) {
    const why = short([sub?.message, sub?.description].filter(Boolean).join(": ") || `HTTP ${res.status}`);
    if (res.status === 400 && /could not resolve|DNS error/i.test(why))
      return { where: "NOT SCANNED (urlscan.io could not resolve the domain)", page: { finalUrl: url, chain: [{ url, status: 0 }], status: 0, title: "", inputs: [], forms: 0,
        text: "", unreachable: true, error: "domain does not resolve: the link is dead or was taken down" } };
    return no("NOT FETCHED", `urlscan.io refused the scan, HTTP ${res.status}: ${why}`);
  }
  const id = String(sub?.uuid ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return no("NOT FETCHED", "urlscan.io sent an answer without a scan id");

  // 2. Poll. 404 means pending. A bad gateway or a dropped connection is worth another try.
  let result;
  for (let wait = FIRST_POLL_MS, step = 2000; ; wait = step, step = Math.min(step * 1.5, MAX_WAIT_MS)) {
    if (wait > left()) return no("NOT READ", `urlscan.io had not finished after ${TOTAL_MS / 1000} s, scan ${id}`);
    await sleep(wait);
    let r;
    try { r = await api(`/api/v1/result/${id}/`); } catch { continue; }
    if (r.status === 410) return no("NOT READ", `urlscan.io deleted scan ${id}`);
    if (r.status === 429) {
      const reset = Number(r.headers.get("X-Rate-Limit-Reset-After"));
      if (reset * 1000 > left()) return no("NOT READ", `${quotaText(r)}, scan ${id}`);
      step = Math.max(step, reset * 1000 || 0);
      continue;
    }
    if (!r.ok) continue;
    result = await body(r);
    if (result?.page && result?.data) break;
  }

  // 3. The result has no visible text or forms, so read urlscan's stored copy of the rendered page.
  let html = "", note;
  try {
    const r = await api(`/dom/${id}/`);
    if (r.ok) html = await r.text(); else note = `urlscan.io has no page snapshot for this scan (HTTP ${r.status})`;
  } catch (e) { note = `urlscan.io page snapshot could not be read: ${short(e).replaceAll(key, "[key]")}`; }

  const page = toEvidence(url, result, html, sub.country);
  Object.assign(page, note && { note }, { scanId: id, resultUrl: `${BASE}/result/${id}/` });
  const kept = String(sub.visibility ?? "private");
  return { where: `urlscan.io (${page.vantage ? page.vantage.country : "country not reported"})${kept === "private" ? "" : `, WARNING: urlscan.io made this scan ${kept.slice(0, 20)}`}`, page };
}

// urlscan's verdicts, scores, tags and brands are left out on purpose: the evidence is what the page shows.
// result.page.ip/country/asn describe the site's server, so they are never used as the vantage.
function toEvidence(url, result, html, submittedCountry) {
  const { page: p, data } = result;
  const primary = [data.requests ?? []].flat().filter((r) => r?.request?.primaryRequest);
  const statusOf = (u) => primary.find((r) => r.response?.response?.url === u)?.response.response.status;
  const failed = primary.map((r) => r.response?.failed?.errorText).filter(Boolean).at(-1);
  const finalUrl = String(p.url || url);
  const status = Number(p.status) || Number(statusOf(finalUrl)) || 0;
  const chain = [data.redirects ?? []].flat().filter((r) => r?.from && r.from !== r.to).slice(0, 20)
    .map((r) => Number.isInteger(r.status) ? { url: r.from, status: r.status } : { url: r.from, status: statusOf(r.from) ?? null, via: String(r.initiator ?? "script") });
  chain.push({ url: finalUrl, status });
  const { title, ...seen } = extractPage(html);
  const country = String(result.scanner?.country || submittedCountry || "").toUpperCase();
  return { finalUrl, chain, status, title: String(p.title || title), ...seen, rendered: true,
    ...(country && { vantage: { country, ip: null, asn: null, org: null } }), // urlscan reports the country only
    ...(result.meta?.processors?.download?.data?.length > 0 && { downloadAttempted: true }),
    ...(!status && { unreachable: true, error: String(failed || "urlscan.io did not load a page").slice(0, 200) }) };
}
