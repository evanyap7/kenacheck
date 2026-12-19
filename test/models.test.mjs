import { test } from "node:test";
import assert from "node:assert/strict";
import { qwenVerdict } from "../src/qwen.mjs";
import { nosanaVerdict, chooseModel, _resetModelCache } from "../src/nosana.mjs";
import { extractJson } from "../src/json.mjs";

const KEYS = ["DASHSCOPE_API_KEY", "QWEN_API_KEY", "QWEN_BASE_URL", "QWEN_MODEL", "NOSANA_API_KEY", "NOSANA_BASE_URL", "NOSANA_MODEL"];
const input = { message: "Your parcel is held", url: "https://x.example", evidence: {}, heuristicFlags: [] };

function withEnv(env, fetchImpl, fn) {
  return async () => {
    const savedEnv = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    const savedFetch = globalThis.fetch;
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, env);
    const calls = [];
    globalThis.fetch = async (u, init) => {
      calls.push({ url: String(u), body: init?.body ? JSON.parse(init.body) : null });
      return fetchImpl(String(u), init, calls.length);
    };
    _resetModelCache();
    try {
      await fn(calls);
    } finally {
      globalThis.fetch = savedFetch;
      for (const k of KEYS) savedEnv[k] === undefined ? delete process.env[k] : (process.env[k] = savedEnv[k]);
      _resetModelCache();
    }
  };
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const reply = (content) => json({ choices: [{ message: { content } }] });

test("env set after import is honoured (Qwen and Nosana)", withEnv(
  { DASHSCOPE_API_KEY: "k", QWEN_BASE_URL: "https://qwen.test/v1/", QWEN_MODEL: "qwen-test", NOSANA_API_KEY: "n", NOSANA_BASE_URL: "https://nos.test/v1", NOSANA_MODEL: "llama-x" },
  () => reply('{"risk":"HIGH","score":90,"reason":"x","reasons":["a"]}'),
  async (calls) => {
    const q = await qwenVerdict(input);
    assert.equal(calls[0].url, "https://qwen.test/v1/chat/completions");
    assert.equal(calls[0].body.model, "qwen-test");
    assert.equal(q.source, "Qwen Cloud (qwen-test)");
    const n = await nosanaVerdict(input);
    assert.equal(calls[1].url, "https://nos.test/v1/chat/completions");
    assert.equal(n.source, "Nosana GPU (llama-x)");
  },
));

test("extractJson handles fences, think blocks and chatter", () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```\n'), { a: 1 });
  assert.deepEqual(extractJson('<think>hmm {not json}</think>\n{"a":2}'), { a: 2 });
  assert.deepEqual(extractJson('Sure! Here it is: {"a":3} hope that helps'), { a: 3 });
  assert.throws(() => extractJson("no json here"), /not valid JSON: no json here/);
});

test("Nosana parses fenced reply with trailing newline, array content parts", withEnv(
  { NOSANA_API_KEY: "n", NOSANA_MODEL: "m" },
  () => json({ choices: [{ message: { content: [{ type: "text", text: '```json\n{"risk":"low","score":5,"reason":"ok"}\n```\n' }] } }] }),
  async () => {
    const n = await nosanaVerdict(input);
    assert.equal(n.risk, "LOW");
    assert.equal(n.score, 5);
    assert.equal(n.reason, "ok");
  },
));

test("Qwen retries once without response_format on 400", withEnv(
  { DASHSCOPE_API_KEY: "k" },
  (u, init, n) => (n === 1 ? new Response("response_format json_object not supported", { status: 400 }) : json({ choices: [{ message: { content: "", reasoning_content: '<think>x</think>{"risk":"HIGH"}' } }] })),
  async (calls) => {
    const q = await qwenVerdict(input);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].body.response_format);
    assert.equal(calls[1].body.response_format, undefined);
    assert.equal(q.risk, "HIGH");
    assert.equal(q.score, 85);
  },
));

test("Qwen error includes status and body, not the key", withEnv(
  { DASHSCOPE_API_KEY: "sk-secret" },
  () => new Response("server exploded", { status: 500 }),
  async (calls) => {
    await assert.rejects(qwenVerdict(input), (e) => /500: server exploded/.test(e.message) && !e.message.includes("sk-secret"));
    assert.equal(calls.length, 1);
  },
));

test("normalisation fixes a sloppy Qwen reply", withEnv(
  { DASHSCOPE_API_KEY: "k" },
  () => reply('{"risk":"high","score":"150","reasons":"Asks for OTP","tellAhMaEn":null}'),
  async () => {
    const q = await qwenVerdict(input);
    assert.equal(q.risk, "HIGH");
    assert.equal(q.score, 100);
    assert.deepEqual(q.reasons, ["Asks for OTP"]);
    assert.equal(q.tellAhMaEn, "");
    assert.equal(q.tellAhMaZh, "");
  },
));

test("unknown risk becomes MEDIUM with default score", withEnv(
  { NOSANA_API_KEY: "n", NOSANA_MODEL: "m" },
  () => reply('{"risk":"maybe"}'),
  async () => {
    const n = await nosanaVerdict(input);
    assert.equal(n.risk, "MEDIUM");
    assert.equal(n.score, 50);
    assert.equal(n.reason, "");
  },
));

test("no key returns null for both and makes no request", withEnv({}, () => { throw new Error("no fetch expected"); }, async (calls) => {
  assert.equal(await qwenVerdict(input), null);
  assert.equal(await nosanaVerdict(input), null);
  assert.equal(calls.length, 0);
}));

test("chooseModel prefers small instruct chat models and skips non-chat", () => {
  const ids = ["BAAI/bge-m3", "nomic-embed-text", "openai/whisper-large-v3", "black-forest-labs/FLUX.1-dev", "deepseek-r1-distill-llama-70b", "mistral-7b-instruct", "meta-llama/Llama-3.1-8B-Instruct", "Qwen/QwQ-32B", "Qwen/Qwen2.5-7B-Instruct"];
  assert.equal(chooseModel(ids), "Qwen/Qwen2.5-7B-Instruct");
  assert.equal(chooseModel(["text-embedding-3", "mistral-7b-instruct", "llama3.1:8b"]), "llama3.1:8b");
  assert.equal(chooseModel(["some-custom-model"]), "some-custom-model");
  assert.equal(chooseModel(["bge-reranker", "nomic-embed"]), null);
  assert.equal(chooseModel([]), null);
});

test("Nosana auto-picks from /models and caches the choice", withEnv(
  { NOSANA_API_KEY: "n" },
  (u) => (u.endsWith("/models") ? json({ data: [{ id: "nomic-embed-text" }, { id: "gemma-2-9b-it" }, { id: "llama-3.1-8b-instruct" }] }) : reply('{"risk":"LOW","score":3,"reason":"fine"}')),
  async (calls) => {
    const a = await nosanaVerdict(input);
    const b = await nosanaVerdict(input);
    assert.equal(a.source, "Nosana GPU (llama-3.1-8b-instruct)");
    assert.equal(b.source, a.source);
    assert.equal(calls.filter((c) => c.url.endsWith("/models")).length, 1);
  },
));

test("Nosana with only non-chat models throws a clear error", withEnv(
  { NOSANA_API_KEY: "n" },
  () => json({ data: [{ id: "nomic-embed-text" }] }),
  async () => {
    await assert.rejects(nosanaVerdict(input), /no chat model currently being served/);
  },
));
