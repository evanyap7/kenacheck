// Pure, testable heuristics. No network, no keys needed.
const BRANDS = [
  { name: "SingPost", words: ["singpost"], domains: ["singpost.com"] },
  { name: "DBS", words: ["dbs", "posb"], domains: ["dbs.com", "dbs.com.sg", "posb.com.sg"] },
  { name: "OCBC", words: ["ocbc"], domains: ["ocbc.com"] },
  { name: "UOB", words: ["uob"], domains: ["uobgroup.com", "uob.com.sg"] },
  { name: "Singtel", words: ["singtel"], domains: ["singtel.com"] },
  { name: "IRAS", words: ["iras"], domains: ["iras.gov.sg"] },
  { name: "CPF", words: ["cpf"], domains: ["cpf.gov.sg"] },
  { name: "HDB", words: ["hdb"], domains: ["hdb.gov.sg"] },
  { name: "gov.sg", words: ["gov.sg", "singpass"], domains: ["gov.sg", "singpass.gov.sg"] },
  { name: "Shopee", words: ["shopee"], domains: ["shopee.sg"] },
  { name: "Grab", words: ["grab"], domains: ["grab.com"] },
];
const SHORTENERS = ["bit.ly", "tinyurl.com", "t.co", "rb.gy", "cutt.ly", "shorturl.at", "is.gd"];
const RISKY_TLD = [".xyz", ".top", ".click", ".buzz", ".icu", ".monster", ".online", ".site", ".live", ".shop"];

export function extractUrls(text) {
  const found = String(text ?? "").match(/https?:\/\/[^\s<>"')]+|(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/[^\s<>"')]*)?/gi) ?? [];
  const urls = [];
  for (const raw of found) {
    const cleaned = raw.replace(/[.,;!?]+$/, "");
    if (!cleaned.includes(".")) continue;
    try {
      const u = new URL(cleaned.startsWith("http") ? cleaned : `https://${cleaned}`);
      if (u.hostname.includes(".")) urls.push(u.href);
    } catch { /* skip */ }
  }
  return [...new Set(urls)];
}

const hostMatches = (host, domain) => host === domain || host.endsWith("." + domain);

export function analyzeMessage(message, url) {
  const text = String(message ?? "").toLowerCase();
  const flags = [];
  let score = 0;
  const add = (points, reason) => { score += points; flags.push(reason); };

  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* ignore */ }

  const mentioned = BRANDS.filter((b) => b.words.some((w) => text.includes(w) || host.includes(w)));
  for (const b of mentioned) {
    if (host && !b.domains.some((d) => hostMatches(host, d)) && b.words.some((w) => host.includes(w))) {
      add(45, `Pretends to be ${b.name}, but the domain is ${host}, not ${b.domains[0]}`);
    } else if (host && !b.domains.some((d) => hostMatches(host, d)) && text.includes(b.words[0])) {
      add(30, `Message claims to be ${b.name}, but the link goes to ${host}`);
    }
  }
  if (SHORTENERS.some((s) => hostMatches(host, s))) add(20, `Link is hidden behind a shortener (${host}), you can't see where it really goes`);
  if (RISKY_TLD.some((t) => host.endsWith(t))) add(15, `Domain ends in ${host.slice(host.lastIndexOf("."))}, a suffix scammers use because it's cheap and disposable`);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) add(35, "Link goes to a raw IP address, not a real organisation's domain");
  if (host.includes("xn--")) add(30, "Domain uses lookalike characters (punycode) to imitate a real site");
  if ((host.match(/-/g) ?? []).length >= 2) add(10, `Domain ${host} is stuffed with hyphens, real organisations rarely do that`);
  if (/\b(otp|one[- ]time (password|pin)|verification code)\b/.test(text)) add(25, "Message mentions an OTP / verification code, real banks never ask you to share or enter one from a link");
  if (/\b(urgent|immediately|within \d+ (hours?|mins?)|account (will be )?(suspended|locked|closed)|final (notice|warning)|act now)\b/.test(text)) add(15, "Message pressures you to act urgently, classic scam tactic so you don't stop to check");
  if (/\b(pay|payment|fee|redelivery|refund|prize|won|claim)\b/.test(text) && mentioned.length) add(10, "Message asks about money (payment / fee / refund / prize) while claiming to be an official organisation");
  if (hostMatches(host, "gov.sg")) { score = Math.max(0, score - 40); flags.push(`Link is on ${host}, a real Singapore government domain`); }
  const legit = BRANDS.find((b) => b.domains.some((d) => hostMatches(host, d)));
  if (legit && !flags.some((f) => f.includes("Pretends"))) { score = Math.max(0, score - 30); flags.push(`Domain matches ${legit.name}'s real domain (${legit.domains[0]})`); }

  return { host, score: Math.min(100, score), flags };
}

const INSTALLER = /\.(apk|xapk|apks|apkm|ipa|mobileconfig|exe|msi|dmg|pkg)$/i;

// Did the link hand over an app installer in place of a page? Returns its name or null.
// The name comes from the site, so only plain characters are kept.
function pushedInstaller(page) {
  const binary = String(page?.text ?? "").includes("\0"); // a plain fetch got the file itself
  if (!page?.downloadAttempted && !binary) return null;
  let last = "";
  try { last = decodeURIComponent(new URL(page.finalUrl).pathname.split("/").pop()); } catch { /* no usable address */ }
  for (const raw of [page.downloadName, last]) {
    const name = String(raw ?? "").replace(/[^\w.\- ]/g, "").trim().slice(-60);
    if (INSTALLER.test(name)) return name;
  }
  return null;
}

export function analyzePage(page) {
  // page = evidence from detonation: {finalUrl, title, text, inputs[], forms}
  const flags = [];
  let score = 0;
  const add = (p, r) => { score += p; flags.push(r); };
  const inputs = (page?.inputs ?? []).join(" ").toLowerCase();
  const text = `${page?.title ?? ""} ${page?.text ?? ""}`.toLowerCase();
  // Short words are matched whole, so "hotpot", "shipping", "discard" and "find" do not count.
  if (/(^|[^a-z])otp|otp([^a-z]|$)|one[- ]time|verification code/.test(inputs + " " + text)) add(35, "Page asks for an OTP / verification code");
  if (/password|(^|[^a-z])pin([^a-z]|$)/.test(inputs)) add(25, "Page asks for a password or PIN");
  if (/card|credit|debit|cvv|expiry/.test(inputs) || /\b(cards?|credit|debit|cvv|expiry)\b/.test(text)) add(30, "Page asks for card details");
  if (/nric|(^|[^a-z])fin([^a-z]|$)|ic number/.test(inputs + " " + text)) add(20, "Page asks for NRIC / FIN");
  if (/bank|paynow|transfer/.test(text) && /pay|fee|\$/.test(text)) add(15, "Page pushes you towards a payment");
  // check.mjs holds any verdict at HIGH when this is set: no model may talk it down.
  const file = pushedInstaller(page);
  const installer = file === null ? null
    : `The link tried to put an app installer (${file}) on your phone, real organisations send you to the official app store instead`;
  if (installer) add(75, installer);
  return { score: Math.min(100, score), flags, installer };
}

// Advice for any MEDIUM or HIGH verdict. Also used when a second opinion raises a LOW,
// so reassuring LOW advice never sits beside a raised risk.
export const WARN_ADVICE = {
  tellAhMaEn: "Don't click this link, it looks like a scam. Don't enter your OTP, password or card details. If you're unsure, call the official hotline yourself.",
  tellAhMaZh: "不要点这个链接，看起来是诈骗。不要输入验证码、密码或银行卡资料。不确定的话，自己打官方热线确认。",
};

export function ruleVerdict(messageScore, pageScore, flags) {
  const score = Math.min(100, Math.round(messageScore * 0.6 + pageScore * 0.7));
  const risk = score >= 50 ? "HIGH" : score >= 25 ? "MEDIUM" : "LOW";
  return {
    risk, score,
    reasons: flags.slice(0, 4),
    ...(risk === "LOW" ? {
      tellAhMaEn: "No red flags found on this link, but still check the sender before entering any details.",
      tellAhMaZh: "这个链接没有发现危险信号，但输入任何资料前还是要确认发送者。",
    } : WARN_ADVICE),
  };
}

// Was a real page fetched and read? Absence of evidence must never look like good news,
// so anything doubtful is "not ok" (check.mjs then refuses to report LOW).
const EVIDENCE = {
  ok: "The page was opened and read.",
  not_fetched: "The link was not opened, so there is no page to look at.",
  network_restricted: "Our checking machine was blocked from reaching the web.",
  wrong_vantage: "The page was opened from the wrong country, so it may not be what you would see.",
  unreachable: "The page did not load, the site may be down or gone.",
  incomplete: "The link kept redirecting and never reached a final page.",
  http_error: "The site answered with an error instead of a page.",
  not_a_page: "The link gave us a file, not a web page we can read.",
  challenge: "The site showed a holding page or robot check instead of its real content.",
  error_page: "The site showed an error message instead of its real content.",
  download: "The link tried to download a file instead of showing a page.",
  empty: "The page came back blank.",
};
// Titles that only bot walls use, whatever the page length.
const WALL_TITLE = /^\s*(just a moment|attention required!?\s*\|\s*cloudflare|ddos-guard|checking your browser|security check(point)?\s*$|(are you|verify (that )?you are|verify you're) (a )?(human|robot))/i;
const WALL_TEXT = /captcha|checking (if the site connection is secure|your browser)|(verify|confirm|prove)( that)? you(('|\u2019)re| are) (a )?(human|not a robot)|are you a (robot|human)|unusual traffic|人机验证|安全验证|真人验证/i;
const SHELL_TEXT = /(enable|requires?|turn on) javascript|javascript (is|must be) (required|disabled|enabled)|redirecting|being redirected/i;
const ERROR_TEXT = /\b(404|page) not found\b|\b403 forbidden\b|\baccess denied\b|\b(500 )?internal server error\b|\b502 bad gateway\b|\b503 service|\bservice (temporarily )?unavailable\b/i;
// A form asking for these is real content even when a robot check sits beside it.
const REAL_INPUT = /pass|pin\b|otp|card|cvv|nric|e-?mail|phone|mobile|user/i;
const SHORT_PAGE = 300; // characters of visible text: walls and error pages are brief, real pages that mention these words are not
const MIN_LETTERS = 20; // letters and digits left once the title is removed: below this ("Loading...") nothing was read

export function evidenceStatus(detonation) {
  const is = (code) => ({ ok: code === "ok", code, reason: EVIDENCE[code] });
  const page = detonation?.page;
  if (!page || typeof page !== "object") return is("not_fetched");
  if (page.networkRestricted) return is("network_restricted");
  // Scam pages show different content by country. With no reported country there is nothing to compare.
  const need = (process.env.REQUIRED_VANTAGE ?? "").trim().toUpperCase(), from = String(page.vantage?.country ?? "").trim().toUpperCase();
  if (need && from && from !== need) return is("wrong_vantage");
  if (page.unreachable) return is("unreachable");
  const http = Number(page.status);
  if (http >= 300 && http < 400) return is("incomplete"); // the last answer was still a redirect
  if (!(http >= 200 && http < 300)) return is("http_error"); // includes 0 and a missing status
  const squash = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
  const title = squash(page.title), text = squash(page.text);
  const inputs = [page.inputs ?? []].flat().join(" ");
  // Backends that count visible inputs settle it: a form of hidden fields shows nothing to a reader.
  const hasForm = Number.isFinite(page.visibleInputs) ? page.visibleInputs > 0 : Boolean(inputs) || Number(page.forms) > 0;
  if (text.includes("\0")) return is("not_a_page"); // binary, such as an APK or PDF
  if (!REAL_INPUT.test(inputs)) {
    const short = text.length < SHORT_PAGE, all = `${title} ${text}`;
    if (WALL_TITLE.test(title) || (short && WALL_TEXT.test(all))) return is("challenge");
    if (short && !hasForm && SHELL_TEXT.test(all)) return is("challenge");
    if (short && !hasForm && ERROR_TEXT.test(all)) return is("error_page");
  }
  const body = title ? text.replace(title, "") : text; // sandbox text repeats the <title>
  if (!hasForm && (body.match(/[\p{L}\p{N}]/gu) ?? []).length < MIN_LETTERS) return is(page.downloadAttempted ? "download" : "empty");
  return is("ok");
}

export const UNVERIFIED_ADVICE = {
  tellAhMaEn: "We could not open this link to check it, so we cannot tell you it is okay. Do not click it, contact the organisation through its official app or hotline instead.",
  tellAhMaZh: "我们打不开这个链接，没办法检查，所以不能说它没有问题。请不要点，改用官方应用程序或官方热线联系该机构。",
};
