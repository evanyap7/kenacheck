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
3. **Daytona** detonates the link in a throwaway sandbox. The redirect chain,
   page title, form fields and visible text come back as evidence. A
   suspicious link is never opened on the host machine.
4. **Qwen Cloud** reads the message and the evidence and returns the verdict:
   risk level, score, short reasons, and a warning to forward in English and
   Simplified Chinese.
5. **Nosana** runs an open model on decentralised GPUs as an independent
   second opinion. It can raise the risk level but never lower it.
6. **Alook** receives the verdict in a shared family safety room through a
   webhook trigger.

## Run it

Needs Node 20 or newer. The only dependency is `@daytona/sdk`.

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

## Honest by design

- Every step in the page lights up only if that service really ran. If a key
  is missing or a call fails, the step is shown as skipped with the reason.
- Without a Qwen key the verdict is labelled `Rule-based fallback` and is
  never presented as a model call.
- Without a Daytona key the app refuses to fetch a suspicious link. Local
  fetching is limited to an allowlist (gov.sg, singpost.com, localhost).
- `/demo` serves a clearly labelled simulation page with a disabled form that
  collects nothing.

## Tests

`npm test` runs 18 tests with Node's built-in test runner, and all 18 pass.
They need no API keys and reach no real host: model calls are stubbed, the
sandbox script runs against a reserved `.invalid` domain, and the tests check
that a missing key never leads to a request. CI runs them on every push and
pull request.

## Layout

| Path | Purpose |
|---|---|
| `src/server.mjs` | HTTP server, `.env` loader, `POST /check`, `GET /health` |
| `src/analyze.mjs` | Link extraction and rule-based scoring |
| `src/detonate.mjs` | Sandbox detonation script and Daytona adapter |
| `src/qwen.mjs` | Primary verdict from Qwen Cloud |
| `src/nosana.mjs` | Second opinion from a Nosana-hosted model |
| `src/alook.mjs` | Posts the verdict to the Alook room |
| `public/index.html` | The page |
| `test/` | `node --test` suites |

## The event

Daytona HackSprint Singapore was held at NUS University Hall on 19 Dec 2026.
Judging covered completeness, innovation, real-life problem solving and use
of the sponsored products; KenaCheck uses all four (Daytona, Qwen Cloud,
Nosana and Alook) in its pipeline.

<p><img src="docs/group-photo.jpg" width="860" alt="Group photo of the event's participants under a screen showing the Daytona, AI Builders, Alook, Nosana and Qwen Cloud logos."></p>

## License

MIT. See [LICENSE](LICENSE).
