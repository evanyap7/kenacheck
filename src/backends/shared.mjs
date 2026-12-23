// Helpers shared by the detonation backends. No network.

export const short = (e) => String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 150);

// Sandbox output can carry extra lines (npm notices), so take the last line that parses as JSON.
export const lastJson = (s) => {
  const lines = String(s).split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{"));
  for (let i = lines.length - 1; i >= 0; i--) { try { return JSON.parse(lines[i]); } catch {} }
  throw new Error("no JSON line in sandbox output: " + String(s).trim().slice(0, 80));
};

// Same title, text, form and input rules as detonationScript, for HTML a backend already holds.
// Two differences: every descriptor of an input is kept, and hidden inputs are counted, not listed.
// Only type="hidden" is known here. Anything hidden by CSS counts as visible.
export function extractPage(source) {
  const raw = String(source).slice(0, 3000000);
  const html = raw.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ").slice(0, 200000);
  const tags = html.match(/<(?:input|textarea|select)\b[^>]*>/gi) ?? [];
  const typeOf = (tag) => (/(?<![\w-])type\s*=\s*["']?([\w-]+)/i.exec(tag)?.[1] ?? "").toLowerCase();
  const fields = tags.filter((t) => !["hidden", "submit", "button", "reset", "image"].includes(typeOf(t)));
  const words = fields.flatMap((t) => [...t.matchAll(/(?<![\w-])(?:name|placeholder|type|id|autocomplete)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]));
  return {
    title: (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || "",
    text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1500),
    forms: (html.match(/<form/gi) || []).length,
    inputs: [...new Set(words)].slice(0, 30),
    visibleInputs: fields.length,
    hiddenInputs: tags.filter((t) => typeOf(t) === "hidden").length,
    passwordFields: fields.filter((t) => typeOf(t) === "password").length,
  };
}
