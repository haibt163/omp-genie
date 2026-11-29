# TypeSafe Jev route and setup

TypeSafe Jev is the primary ranker in Genie's opt-in strict mode (`/genie --strict`). Default `/genie`
does not call Jev. This page records how OMP reaches it, how to configure it, and the route decision.

## Credential setup (PowerShell, Windows)

Verified against OMP 19.3.0 and `@oh-my-pi/pi-catalog`'s `rules/auth/typesafe.kdl`.

Two supported paths:

1. **Environment variable for one shell session**

   ```powershell
   $env:TYPESAFE_API_KEY = "<your TypeSafe key>"
   omp
   ```

   The variable is read by OMP's auth registry. It is not written to disk. Create or copy a key at
   <https://console.typesafe.ai/keys>. Do not put it in a tracked `.env` or `models.yml`.

2. **OMP's encrypted credential store**

   ```powershell
   omp login typesafe
   ```

   Paste the key when prompted. OMP stores it encrypted in its agent database; `/genie doctor`
   reports `Credential: present (api_key)` without printing the value. `omp auth export` can list
   provider names but must be handled as secret material.

For bash/macOS/Linux use `export TYPESAFE_API_KEY="..."` instead.

`TYPESAFE_BASE_URL` is an origin without `/v1`; the default is `https://api.typesafe.ai`. The OMP
catalog seeds `typesafe/jev-1.14.0`, `typesafe/jev-latest`, and `typesafe/jev-preview` as judge-kind
models with `api: "typesafe"`.

## Route comparison

| Route | How | Works now | Credential handling | Stability | Verdict |
| --- | --- | --- | --- | --- | --- |
| (a) OMP-internal judge, native TypeSafe | `resolveJudge({purpose:"genie"})` → `judge.withCandidate` → `POST /v1/systemone` | **VERIFIED** on OMP 19.3.0: primary `typesafe/jev-1.14.0`, native, 365–369 ms, answers returned, usage reported | OMP auth registry; env var or encrypted store. Genie never reads the key. | Internal OMP export, capability-gated; the tested release is 19.2.1, 19.3.0 probed and labelled untested | **Primary** |
| (b) OpenRouter-hosted Jev | OMP catalog seed `openrouter/~typesafe/jev-latest`, `api: "openrouter-decisions"`, `POST https://openrouter.ai/api/alpha/decisions` | **UNVERIFIED live**: the catalog seed exists, but this host has no OpenRouter credential | A second credential (`OPENROUTER_API_KEY`) and a second provider hop | Same OMP internal judge seam; OpenRouter's alpha endpoint | Documented fallback: change the judge role, no Genie code |
| (c) Direct TypeSafe SDK/HTTP | `TYPESAFE_API_KEY` + `POST /v1/systemone` from Genie | **UNVERIFIED live from Genie**; the same request shape is verified through OMP's native route | Genie would need to resolve the key itself, duplicating OMP's auth, retry, and rotation | Genie-owned HTTP client; independent of OMP's judge export | Rejected as primary: duplicates credential and transport handling; no measured benefit |

Evidence for (a): `scripts/judge-route-probe.ts` on 2026-11-29, OMP 19.3.0, fixed sentence
`"The quick brown fox jumps over the lazy dog."`, three typed questions (noul, choice, score).
Result: `ok: true`, `api: typesafe`, `provider: typesafe`, `model: jev-1.14.0`, `kind: native`,
latency `369 ms`, usage `402 input / 71 output`, cost `$0.000016884`, all three answer ids present.

Evidence for (b): `node_modules/@oh-my-pi/pi-catalog/src/compat/rules/providers/openrouter.kdl`
seeds `~typesafe/jev-latest` and `typesafe/jev-1.14` on `openrouter-decisions`. OpenRouter's public
model list exposes `typesafe/jev-router` with no listed endpoints; no live call was made.

## Decision

Use route (a): OMP's resolved judge role with the native TypeSafe wire. It works end to end now, keeps
the key inside OMP's credential handling, reuses OMP's retry/chunking/attribution, and is already the
seam the extension had. Route (b) stays a user-level fallback by changing the judge role; no Genie
code is needed. Route (c) is not implemented: it would duplicate OMP's transport and credential
handling for no measured gain.

## Limits and cost

From TypeSafe's own documentation (`docs.typesafe.ai/models`, `docs.typesafe.ai/api/errors`):

- `POST /v1/systemone`; body limit 32 MiB; 64 nesting levels; finite numbers only.
- Jev 1.14: 64k context per request, 32k per question, **no separate question-count limit**.
- Price: **$0.042 per million input tokens; output free**.
- 429/529: exponential backoff; OMP's native judge handles retries.

Genie keeps each triage batch at up to 8 observations and rejects a sanitised batch over 32 KiB
before consent. The observed 9-observation run used 3 requests, `16,547 input / 2,271 output` tokens,
and `$0.000695` of Jev usage.

## `/genie doctor`

`/genie doctor` reports the OMP version, resolved route/provider/model/API host, credential
present/absent and its source kind, and capability checks. After interactive consent it sends one
fixed harmless sentence with one noul, one choice, and one score question, then reports answer ids,
probabilities, latency, and usage/cost. Headless runs send nothing.

Live result on 2026-11-29, OMP 19.3.0, using the harness-only consent path in a marked temporary
fixture copy (the product's interactive dialog was not used for this run):

```text
Judge route: typesafe/jev-1.14.0 (typesafe at api.typesafe.ai)
Credential: present (api_key)
Answered by: typesafe / typesafe / jev-1.14.0 (native)
Latency: 365 ms
usage: 439 input, 71 output, $0.000018
mentions_animal: noul 0.9100
sentence_kind: choice statement (statement=1.0000, question=0.0000, command=0.0000)
tone: score 0.030 (0=0.9700, 1=0.0300, 2=0.0000)
Result: VERIFIED
```

The interactive consent dialog itself is covered by deterministic tests with a fake UI. A live
interactive TUI run was not completed in this pass.

## Pipeline privacy

- The main model sees project files through `read`/`grep`/`glob`, as in any OMP turn.
- Jev sees only sanitised observations after consent: project goals, focus, assumptions, titles,
  claims, why-it-matters text, file paths, line ranges, short redacted quotes, and a small verified
  context window around each citation (at most three lines each side). It does not see the
  conversation, full files, images, system prompts, or exact next prompts.
- A separate duplicate pass sees only project goals, observation ids/titles, and lenses.
- Jev answers six typed questions per observation: real defect, project-specific, quote support,
  generic advice, actionable-soon, and severity. A candidate is admitted to the report only if it
  clears the calibrated-abstention gate in `src/scoring.ts:JEV_GATE`; below-bar candidates are
  omitted and the report can contain fewer than three or no recommendations.
- No key, credential value, or endpoint secret is sent to Jev or shown in the report.

## Evaluation result

The pre-registered v2 held-out run found Genie+Jev recall@3 53.3% vs the plain prompt's 20.0%, but
failed the unsupported-citation (0% vs 0%) and cost (3.57×) criteria. It also did not beat Genie
without Jev (57.8% recall at 4.04× baseline cost). The v2 clean-control and decoy rows were later
found invalid: the clean fixture contained real defects and the decoys overlapped seeded issues. See
`docs/evals-v2-audit.md`.

The v3 pipeline adds a real-defect question, verified context windows, and calibrated abstention.
On the pre-registered v3 held-out comparison to Genie without Jev, C' passed all four criteria:
clean-control padding 9 → 1, exact recall 64.4% vs 51.1%, mean cost $0.015930 (≤ $0.03), and
unsupported citations 0.0% vs 0.0%. Jev therefore earns a core role **inside Genie** under that
comparison.

It does not make Genie the best measured discovery tool. A plain prompt that asks for file and line
citations scored 93.3% exact recall at $0.003809/run, beating C' (64.4%, $0.015930). Jev is not
announced as an accuracy improvement over a citation-instructed prompt. Full tables:
`docs/evals.md`.
