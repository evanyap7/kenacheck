# KenaCheck

**Don't click it. Detonate it.**

**1st place at Daytona HackSprint Singapore** (19 Dec 2026). Built and demoed
the same afternoon by a team of two: Evan Yap and Han Jia Wei.

[Pitch video (2:29)](https://youtu.be/5OFc4-esvS8), with screen captures of a real check.

<p><img src="docs/first-place.jpg" width="420" alt="Evan Yap and Jia Wei standing under a screen that reads 1st place, JEWY, KenaCheck."></p>

A scam link checker for Singapore families. Ah Ma forwards a suspicious
SingPost, DBS or OCBC message. Instead of anyone clicking the link, KenaCheck
opens it inside a disposable sandbox, reads what the page asks for, and tells
the family in plain English and Chinese what it found, or that no red flags
were found.

## How it works

1. **Paste** the forwarded WhatsApp or SMS message into the page.
2. **Heuristics** pull out the link and flag brand impersonation, risky
   domains, link shorteners, urgency language and OTP requests.
3. **Detonation** opens the link away from the host machine. The redirect
   chain, page title, form fields and visible text come back as evidence. The
   backend is pluggable: a **Daytona** sandbox (used at the hackathon),
   **urlscan.io**, or real Chromium in an **E2B** sandbox. A suspicious link
   is never opened on the host machine.
4. **Qwen Cloud** reads the message and the evidence and returns the verdict:
   risk level, score, short reasons, and a warning to forward in English and
   Simplified Chinese.
5. **Nosana** runs an open model on decentralised GPUs as an independent
   second opinion. It can raise the risk level but never lower it.
6. **Alook** receives the verdict in a shared family safety room through a
   webhook trigger.

## Run it

Needs Node 20 or newer. The dependencies are `@daytona/sdk` and `e2b`; the
`e2b` package itself asks for Node 22.19 or newer.

```bash
npm install
cp .env.example .env   # add your keys, never commit this file
npm test
npm start              # http://localhost:3000
```

`GET /health` reports which keys are present as booleans only.
`node scripts/probe.mjs` checks that the keys in `.env` actually work and
lists the models they can see, without printing any key.

Two demo messages are built into the page: a fake SingPost redelivery text
(expected red) and a real CPF reminder (expected green).

### Choose where links are opened

Set `DETONATION_BACKEND` in `.env`. `.env.example` explains every variable.

| Value | What opens the link | Status |
|---|---|---|
| `daytona` | Script in a Daytona sandbox, no browser | The tier used at the hackathon cannot reach the open web |
| `urlscan` | urlscan.io's browser, private scan, Singapore by default | Tested with stubs only, not yet run against a real link |
| `e2b` | Chromium with an iPhone profile in an E2B sandbox | Tested with stubs only, not yet run against a real link |
| `local` | This machine, allowlisted sites only | For the demo page |

For `urlscan`, set `URLSCAN_API_KEY`. Whether an account may choose
`DETONATION_COUNTRY=sg` depends on the account.

For `e2b`, build the browser template once. E2B picks the region by project, so
for Singapore first ask E2B support to enable AP-Southeast-1, create a project
there and use that project's key. The CLI needs Node 22.19 or newer.

```bash
npm install -g @e2b/cli
export E2B_API_KEY=...              # key from the AP-Southeast-1 project
export E2B_DOMAIN=e2b-tango.dev     # leave unset for E2B's default region
e2b template create kenacheck-browser -p sandbox/e2b --cpu-count 2 --memory-mb 2048
```

Then set `DETONATION_BACKEND=e2b`, `E2B_API_KEY`, `E2B_DOMAIN`,
`E2B_TEMPLATE=kenacheck-browser` and `REQUIRED_VANTAGE=SG` in `.env`.

## Honest by design

- If the sandbox could not actually read the page (blocked, dead, an error
  page, a CAPTCHA wall or an empty shell), the verdict is `UNVERIFIED`, shown
  as "Could not check this link". A page that was never read can never come
  back as "no red flags found", whatever the models say.
- A link that pushes an app installer (an APK, for example) is always `HIGH`.
  No model can lower it.
- Every step in the page lights up only if that service really ran. If a key
  is missing or a call fails, the step is shown as skipped with the reason.
- Without a Qwen key the verdict is labelled `Rule-based fallback` and is
  never presented as a model call.
- Without a working detonation backend the app refuses to fetch a suspicious
  link. Local fetching is limited to an allowlist (gov.sg, singpost.com,
  localhost).
- With `REQUIRED_VANTAGE` set, a page seen from another country is
  `UNVERIFIED`, because scam sites often show strangers a harmless page.
- `/demo` serves a clearly labelled simulation page with a disabled form that
  collects nothing.

## Tests

`npm test` runs 100 tests with Node's built-in test runner, and all 100 pass.
They need no API keys and reach no real host: model and sandbox service calls are stubbed, the
sandbox script runs against a reserved `.invalid` domain, and the tests check
that a missing key never leads to a request. CI runs them on every push and
pull request.

## Layout

| Path | Purpose |
|---|---|
| `src/server.mjs` | HTTP server, `POST /check`, `GET /health` |
| `src/check.mjs` | The whole check, message in and verdict out, importable without starting the server |
| `src/env.mjs` | `.env` loader |
| `src/analyze.mjs` | Link extraction and rule-based scoring |
| `src/detonate.mjs` | Backend registry, sandbox script, Daytona adapter and local allowlist |
| `src/backends/` | urlscan.io and E2B adapters, and the browser script E2B runs |
| `sandbox/e2b/` | Dockerfile for the E2B browser template |
| `src/qwen.mjs` | Primary verdict from Qwen Cloud |
| `src/nosana.mjs` | Second opinion from a Nosana-hosted model |
| `src/alook.mjs` | Posts the verdict to the Alook room |
| `public/index.html` | The page |
| `test/` | `node --test` suites |
| `bench/` | Benchmark runner and scorer, see [bench/README.md](bench/README.md) |

## The event

Daytona HackSprint Singapore was held at NUS University Hall on 19 Dec 2026.
Judging covered completeness, innovation, real-life problem solving and use
of the sponsored products; KenaCheck uses all four (Daytona, Qwen Cloud,
Nosana and Alook) in its pipeline.

<p><img src="docs/group-photo.jpg" width="860" alt="Group photo of the event's participants under a screen showing the Daytona, AI Builders, Alook, Nosana and Qwen Cloud logos."></p>

## License

MIT. See [LICENSE](LICENSE).
