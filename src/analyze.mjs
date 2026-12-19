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
      add(45, `Pretends to be ${b.name}, but the domain is ${host} — not ${b.domains[0]}`);
    } else if (host && !b.domains.some((d) => hostMatches(host, d)) && text.includes(b.words[0])) {
      add(30, `Message claims to be ${b.name}, but the link goes to ${host}`);
    }
  }
  if (SHORTENERS.some((s) => hostMatches(host, s))) add(20, `Link is hidden behind a shortener (${host}) — you can't see where it really goes`);
  if (RISKY_TLD.some((t) => host.endsWith(t))) add(15, `Domain ends in ${host.slice(host.lastIndexOf("."))}, a suffix scammers use because it's cheap and disposable`);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) add(35, "Link goes to a raw IP address, not a real organisation's domain");
  if (host.includes("xn--")) add(30, "Domain uses lookalike characters (punycode) to imitate a real site");
  if ((host.match(/-/g) ?? []).length >= 2) add(10, `Domain ${host} is stuffed with hyphens — real organisations rarely do that`);
  if (/\b(otp|one[- ]time (password|pin)|verification code)\b/.test(text)) add(25, "Message mentions an OTP / verification code — real banks never ask you to share or enter one from a link");
  if (/\b(urgent|immediately|within \d+ (hours?|mins?)|account (will be )?(suspended|locked|closed)|final (notice|warning)|act now)\b/.test(text)) add(15, "Message pressures you to act urgently — classic scam tactic so you don't stop to check");
  if (/\b(pay|payment|fee|redelivery|refund|prize|won|claim)\b/.test(text) && mentioned.length) add(10, "Message asks about money (payment / fee / refund / prize) while claiming to be an official organisation");
  if (hostMatches(host, "gov.sg")) { score = Math.max(0, score - 40); flags.push(`Link is on ${host} — a real Singapore government domain`); }
  const legit = BRANDS.find((b) => b.domains.some((d) => hostMatches(host, d)));
  if (legit && !flags.some((f) => f.includes("Pretends"))) { score = Math.max(0, score - 30); flags.push(`Domain matches ${legit.name}'s real domain (${legit.domains[0]})`); }

  return { host, score: Math.min(100, score), flags };
}

export function analyzePage(page) {
  // page = evidence from detonation: {finalUrl, title, text, inputs[], forms}
  const flags = [];
  let score = 0;
  const add = (p, r) => { score += p; flags.push(r); };
  const inputs = (page?.inputs ?? []).join(" ").toLowerCase();
  const text = `${page?.title ?? ""} ${page?.text ?? ""}`.toLowerCase();
  if (/otp|one[- ]time|verification code/.test(inputs + " " + text)) add(35, "Page asks for an OTP / verification code");
  if (/password|pin/.test(inputs)) add(25, "Page asks for a password or PIN");
  if (/card|credit|debit|cvv|expiry/.test(inputs + " " + text)) add(30, "Page asks for card details");
  if (/nric|fin|ic number/.test(inputs + " " + text)) add(20, "Page asks for NRIC / FIN");
  if (/bank|paynow|transfer/.test(text) && /pay|fee|\$/.test(text)) add(15, "Page pushes you towards a payment");
  return { score: Math.min(100, score), flags };
}

export function ruleVerdict(messageScore, pageScore, flags) {
  const score = Math.min(100, Math.round(messageScore * 0.6 + pageScore * 0.7));
  const risk = score >= 50 ? "HIGH" : score >= 25 ? "MEDIUM" : "LOW";
  return {
    risk, score,
    reasons: flags.slice(0, 4),
    tellAhMaEn: risk === "LOW"
      ? "This link looks okay, but still check the sender before entering any details."
      : "Don't click this link — it looks like a scam. Don't enter your OTP, password or card details. If you're unsure, call the official hotline yourself.",
    tellAhMaZh: risk === "LOW"
      ? "这个链接看起来没问题，但输入任何资料前还是要确认发送者。"
      : "不要点这个链接，看起来是诈骗。不要输入验证码、密码或银行卡资料。不确定的话，自己打官方热线确认。",
  };
}
