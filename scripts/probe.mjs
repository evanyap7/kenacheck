// Checks that the sponsor keys in .env actually work.
// Prints HTTP statuses and model ids only. Never prints a key.
import { readFileSync, existsSync } from "node:fs";

if (existsSync(".env")) for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
}

const redact = (s, key) => (key ? String(s).split(key).join("<key>") : String(s));

async function call(url, key, body) {
  try {
    const r = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, ok: r.ok, json, snippet: redact(text.slice(0, 200), key) };
  } catch (e) {
    return { status: 0, ok: false, json: null, snippet: String(e.cause?.code ?? e.message) };
  }
}

const say = (...a) => console.log(...a);

// Qwen Cloud
{
  const key = process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY;
  say("\n== Qwen Cloud ==");
  if (!key) say("no DASHSCOPE_API_KEY in .env");
  else {
    const bases = [...new Set([
      process.env.QWEN_BASE_URL,
      "https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1",
      "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
      "https://dashscope-us.aliyuncs.com/compatible-mode/v1",
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    ].filter(Boolean))];
    const models = [...new Set([process.env.QWEN_MODEL, "qwen-flash", "qwen-plus", "qwen-turbo", "qwen3.5-plus"].filter(Boolean))];
    for (const base of bases) {
      const list = await call(`${base}/models`, key);
      const ids = (list.json?.data ?? []).map((m) => m.id);
      say(`${base}\n  GET /models -> ${list.status}${ids.length ? `, ${ids.length} models` : ""}${list.ok ? "" : "  " + list.snippet}`);
      if (ids.length) say("  qwen ids: " + ids.filter((i) => /qwen/i.test(i) && !/vl|audio|tts|asr|ocr|embed|image|omni|mt|coder|livetranslate/i.test(i)).slice(0, 25).join(", "));
      if (list.status === 401) continue;
      for (const model of models) {
        const chat = await call(`${base}/chat/completions`, key, { model, max_tokens: 8, messages: [{ role: "user", content: "Reply with the single word OK" }] });
        say(`  chat ${model} -> ${chat.status}${chat.ok ? "  WORKS: " + JSON.stringify(chat.json?.choices?.[0]?.message?.content ?? "") : "  " + chat.snippet}`);
        if (chat.ok) { say(`  >> use QWEN_BASE_URL=${base}  QWEN_MODEL=${model}`); break; }
      }
    }
  }
}

// Nosana
{
  const key = process.env.NOSANA_API_KEY;
  const base = process.env.NOSANA_BASE_URL || "https://inference.nosana.com/v1";
  say("\n== Nosana ==");
  if (!key) say("no NOSANA_API_KEY in .env");
  else {
    const list = await call(`${base}/models`, key);
    const ids = (list.json?.data ?? []).map((m) => m.id);
    say(`GET /models -> ${list.status}${list.ok ? "" : "  " + list.snippet}`);
    say(ids.length ? "models being served:\n  " + ids.join("\n  ") : "no models listed");
  }
}

// Daytona and Alook are checked by running the app (they create a sandbox and post a message).
say("\n== Daytona ==\n" + (process.env.DAYTONA_API_KEY ? "key present, verify by running a check in the app" : "no DAYTONA_API_KEY in .env"));
say("\n== Alook ==\n" + (process.env.ALOOK_TRIGGER_URL ? "trigger URL present, verify by running a check in the app" : "no ALOOK_TRIGGER_URL in .env"));
