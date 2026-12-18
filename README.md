# OMP Genie

[![CI](https://github.com/haibt163/omp-genie/actions/workflows/ci.yml/badge.svg)](https://github.com/haibt163/omp-genie/actions/workflows/ci.yml)

User-invoked, evidence-grounded opportunity discovery and prioritisation for
[OMP](https://github.com/can1357/oh-my-pi).

Genie has two modes. Default `/genie` asks the main model for the three most valuable next steps,
each with a cited file and line range. `/genie --strict` is the opt-in structured mode: it sweeps nine
diagnostic lenses, emits up to 25 evidence-backed observations, checks citations locally, optionally
triages with **TypeSafe Jev** after consent, clusters duplicates, and applies a calibrated-abstention
gate. Strict mode can return fewer than three recommendations or none; it trades some recall for
restraint on clean projects.

Both modes are **static-only at the OMP tool level**: they activate only `read`, `grep`, and `glob`
(plus Genie's own ranking tool in strict mode). They cannot run shell commands, project scripts,
tests, builds, package managers, git, `gh`, subagents, MCP tools, or other extensions.

The default path makes **no TypeSafe Jev request** and does not show the Jev consent dialog.
`/genie doctor` reports the resolved Jev route, credential presence, capability checks, and — after
interactive consent — makes one fixed real request and reports probabilities, latency, and cost.

Evaluation does not claim Genie beats a citation-instructed plain prompt at discovery. See
[docs/evals.md](docs/evals.md) and [docs/evals-v4.md](docs/evals-v4.md).

Tested against **OMP 19.2.1** on Windows. Strict-mode Jev triage and `/genie doctor` were exercised
live on **19.3.0**. A scripted check exercised both modes on **19.4.3** with a local model fixture.
See [compatibility](#compatibility).

## 30-second demonstration

Actual headless run on the public [`jonschlinkert/is-odd`](https://github.com/jonschlinkert/is-odd)
repository at commit `a80ee0d831a8ee69f1fad5b4673491847975eb26` (MIT), OMP 19.2.1, main model
`dolphin/deepseek-ai/DeepSeek-V4.1-Flash`, strict mode. Command:
`omp --mode json -p "/genie --strict" --no-session --auto-approve --max-cost 0.20 --max-time 300 -e <repo>/src/extension.ts`
with that clone as cwd. Actual `tool_execution_start` events: `read` 19, `glob` 1, `genie_rank` 2
(the first call was a validation retry), no `bash`/`eval`/`task`.

```text
> /genie --strict

# OMP Genie — all lenses

**Execution mode:** static-only. Genie activated only read, grep, and glob; no shell,
package manager, or project script was available.
**OMP version:** 19.2.1.
**Main model:** dolphin/deepseek-ai/DeepSeek-V4.1-Flash.

**Independent judgement:** NOT INDEPENDENTLY JUDGED — interactive consent is unavailable
in this host mode.

## 1. is-odd input validation runs after Math.abs coercion, so non-numbers bypass the TypeError contract

**Classification:** MUST FIX / VERIFY NOW
**Evidence status:** VERIFIED
**Priority score (heuristic):** 93/100

**Evidence:**
- `index.js:12-16` — verified quote
- `test.js:28-31` — verified quote
- `README.md:17-17` — verified quote

**What was observed:** index.js computes Math.abs(value) first and only then checks isNumber(n).
Because Math.abs applies ECMAScript ToNumber, isOdd(true) becomes isOdd(1) and returns true;
isOdd(false), isOdd(null), isOdd(''), isOdd([]) and isOdd(' ') all become 0 and return false
without throwing. isOdd('foo') still throws, so behavior is inconsistent across invalid inputs.
**Exact next prompt:**
In is-odd, verify the input-validation bypass: add negative tests to test.js for true, false,
null, '', [] and ' ', confirm the current behavior, then fix index.js so only numbers and
numeric strings are coerced (e.g. gate on typeof value before Math.abs) and update the README
input contract.
```

The run produced three recommendations (one MUST FIX, two FUTURE WORK); the third was correctly
downgraded to **CONFLICTING / INSUFFICIENT** after a quote did not match its cited range. The full
verbatim report is in [docs/demo.md](docs/demo.md). The finding below is **unconfirmed by the
is-odd maintainer**; it is a static-analysis lead with a verification-first prompt, not a reported
upstream defect.

Independent judging was skipped because headless mode has no interactive consent surface.
`/genie --strict` did not run the project's `npm test`; the finding is static and the prompt starts with
verification.

## Install

Genie is source-only. It is not published to npm, and `npm install omp-genie` is not available.

### Windows (PowerShell)

Clone and try it for one OMP session:

```powershell
git clone https://github.com/haibt163/omp-genie.git
cd omp-genie
omp -e .\src\extension.ts
```

Install the clone as a persistent local plugin:

```powershell
omp plugin install $PWD
omp plugin list
```

Remove it cleanly:

```powershell
omp plugin uninstall omp-genie
```

### macOS / Linux

Clone and try it for one OMP session:

```sh
git clone https://github.com/haibt163/omp-genie.git
cd omp-genie
omp -e ./src/extension.ts
```

Install the clone as a persistent local plugin:

```sh
omp plugin install "$PWD"
omp plugin list
```

Remove:

```sh
omp plugin uninstall omp-genie
```

`omp -e <path>` is the method exercised during development. `omp plugin install <local path>` is
OMP's local-link install path; it was not installed into the owner's OMP environment during this
hardening pass. Restart OMP after installing a plugin.

## Usage

```text
/genie                    # citation-requiring three-recommendation review, static-only
/genie --strict           # structured discovery + opt-in TypeSafe Jev gate
/genie --strict security  # strict mode, one focus
/genie doctor             # route, credential presence, capability, one fixed real Jev request
/genie-run 1              # run the exact next prompt from the last strict report (TUI only)
```

Both modes snapshot your active tools, replace them with the static allowlist, verify the host
applied the restriction, and only then start one normal OMP turn. If OMP keeps an execution-capable
tool active, Genie restores your tools and refuses to start. After completion, cancel, failure,
session clear, or session change, it restores the exact original set.

The default path activates only `read`, `grep`, and `glob`. It asks the main model for the three most
valuable next steps, each with a cited file and line range. It does not activate `genie_rank`, does not
request Jev, and never shows the Jev consent dialog.

Strict mode adds `genie_rank`. The main model reads the project, records every lens as `finding`,
`no_finding`, `not_inspected`, or `not_applicable`, and calls `genie_rank` once. The tool validates
the input, checks file citations (path, line range, exact quote), sanitises the judge payload,
optionally requests independent judgement after explicit consent, computes the score and
classification in code, and returns the report.

If a strict-mode project-goal summary is wrong, reply with the correction and run `/genie --strict`
again. If a material ambiguity exists, strict mode asks one focused question and stops instead of
ranking on a guess.

Static-only has a real evidence cost: git history, issue/PR metadata, tests, builds, and runtime
behaviour are unavailable. Genie marks those lenses `not_inspected` and frames dependent findings as
UNVERIFIED. It does not pretend to have run them.

In strict mode with Jev, if no candidate clears the calibrated bar, Genie returns fewer than three
recommendations or none; it does not pad with generic advice. Without consent or a usable judge, strict
mode falls back to the labelled reduced ranking. A "clean" synthetic control still produced real
future-work suggestions in v3, so treat "fewer than three" as a product discipline, not proof of
accuracy.

## What Genie does and does not do

The default path returns three citeable next steps from the main model. Strict mode adds
project-specific observations, checked citations, a Jev-assisted ranking when consented, and
copy-ready prompts. Genie is not a code reviewer, task runner, autonomous coding agent, MCP server, or
a replacement for OMP's tools. Jev is the primary ranker inside strict mode, not a wrapper product.

The extension never edits project files, commits, pushes, opens PRs, installs packages, or runs a
recommendation automatically. `/genie-run` is an explicit TUI command that sends the selected exact
prompt through OMP under your normal tools and approval policy; it is not Genie executing the
recommendation. There are no background hooks, scheduled analysis, vector databases, multi-agent
orchestration, or persistent recommendation caches.

## Privacy

- **Main provider:** file contents and tool results the main model reads go to your configured main
  provider as in any ordinary OMP turn. Genie does not add a second copy.
- **TypeSafe Jev (strict mode only):** Jev gets only sanitised observations: project goals, focus,
  assumptions, and per-observation title, lens, claim, why-it-matters, paths, line ranges, short
  quotes, and a small verified context window around each citation (at most three lines each side).
  The duplicate pass gets only goals, ids/titles, and lenses. It does not get the conversation, full
  files, images, system prompts, or exact next prompts. One batch is capped at **32 KiB** after
  sanitisation, including context. The default path sends nothing to Jev.
- **Consent (strict mode and doctor only):** the Jev call happens only after an affirmative
  `ctx.ui.confirm` in the interactive TUI. Headless, RPC, ACP, and no-UI strict sessions send nothing
  and rank in labelled reduced mode. The dialog shows the primary provider/model/API and sanitised
  endpoint host, configured fallback candidates where enumerable (otherwise the exact OMP route
  source), observation count, request count, evidence categories, and size. The only exception is the
  marked eval-only gate in `SECURITY.md`.
- **Redaction:** before sending, Genie redacts common credential shapes, connection-URL passwords, and
  password/token assignments; it denies `.env*`, private keys, credential stores, `.git`,
  `node_modules`, and build output. **This is best-effort, not comprehensive secret detection.** False
  positives and negatives are possible. Do not treat it as a guarantee.
- **No telemetry, analytics, background timers, persistent recommendation database, or file writes.**
- The only in-memory state is the last strict-mode top-three report for `/genie-run`, keyed by session
  and cleared on switch/clear/shutdown.

See [SECURITY.md](SECURITY.md) and [docs/architecture.md](docs/architecture.md).

## How is this different?

| Project | What it does | Difference from Genie |
| --- | --- | --- |
| [Blindspot Audit](https://github.com/MJL-ren/blindspot-audit) | Portable agent skill: profiles a project, sweeps lenses, reports ranked findings, keeps a ledger | Closest broad overlap. No OMP-native command, code-checked citations, exact next prompt/pick-to-run, or consent-gated judge; uses a persistent ledger Genie deliberately excludes. |
| [Next Prompt](https://github.com/gamaraan/next-prompt-extension) | OMP/Pi extension that suggests one next prompt from the recent conversation | Conversation-local follow-up. No project-wide sweep, diagnostic lenses, evidence citations, ranking, or judge. |
| [Jev Tools](https://github.com/NomenAK/jev-tools) / [OMP Jev Tools](https://github.com/gnoviawan/omp-jev-tools) | Judgment/evidence primitives exposed as tools | Complementary primitives. No project opportunity discovery, lens sweep, top-three ranking, or exact next prompt. |
| OMP Genie | OMP-native citation-requiring default; optional strict mode with code-checked citations, TypeSafe Jev triage, duplicate clustering, exact prompts | The bundle above; ranking weights are heuristic, not calibrated. |

These comparisons are from the public project descriptions and Phase 0 source/metadata inspection in
[docs/verification.md](docs/verification.md) §2. No claim is made that Genie is better for every user;
if a reusable prompt or a judgment primitive is all you need, those projects may be sufficient.

## TypeSafe Jev role and limits

- Jev is the **primary ranker in strict mode** (55 of 100 points): project-specificity, quote support,
  generic advice, actionable-soon, and severity. Checked evidence is 25; the main model keeps 20. See
  [docs/typesafe.md](docs/typesafe.md). The default citation path does not use Jev.
- Jev also answers a **real-defect** question. A Jev-mode candidate is shown only if it clears every
  calibrated-abstention threshold: real defect ≥ 0.90, quote support ≥ 0.30, project-specific ≥ 0.50,
  generic ≤ 0.30, actionable-soon ≥ 0.50. Candidates below the bar are omitted; a run returns up to
  three, or fewer, or nothing. It does not pad. Thresholds are provisional and tuned on dev fixtures
  only, not calibrated risk.
- If Jev is unavailable — no key, no UI/consent, timeout, missing answer id, missing attribution, or a
  same-model-family answer — the run falls back to a **labelled reduced ranking** on checked evidence
  and the main model. No probabilities, usage, or backend are invented.
- The adapter uses an internal OMP export and is allowed only when runtime capability checks pass:
  import, `resolveJudge`, settings, judge resolution, required methods, primary model, question/answer
  shape, and a different model family.
- 19.2.1 is the tested version. 19.3.0 passed the same checks and is labelled **UNTESTED OMP VERSION**.
- Jev usage is reported when the backend returns it; it is not included in OMP's session cost totals.
- The live network path is **VERIFIED** on OMP 19.3.0: `/genie doctor` returned all three typed answers
  from `typesafe/jev-1.14.0` in 365 ms. The route probe recorded `$0.000016884` for one fixed request.
- `/genie doctor` reports the route and credential source. Setup: `omp login typesafe` or
  `$env:TYPESAFE_API_KEY` in the shell that launches OMP. Full steps:
  [docs/typesafe.md](docs/typesafe.md).

## Compatibility

No range is labelled tested because one release passed.

| OMP version | Core extension | Jev capability probe | Jev network | Classification |
| --- | --- | --- | --- | --- |
| 19.2.1 | Tested: deterministic + live static | Passed 2026-11-27 | Live call not observed on 19.2.1; route probe verified on 19.3.0 | **Tested / probe passed** |
| 19.3.0 | Live static and Jev triage run | Passed 2026-11-29 | **VERIFIED** via `/genie doctor` and the route probe | **Probe passed / network verified; version still labelled untested** |
| 19.4.3 | Both modes and active-tool restoration passed the scripted Windows check | API checks passed; independent local route and real TUI decline verified; same-family fallback rejected | Unverified | **Scripted host check passed; version still labelled untested for Jev** |
| Other 19.x versions | Untested, warning | Not run | Allowed only if probe passes; **UNTESTED OMP VERSION** | **Untested-with-warning** |
| < 19.2.1 | Unsupported | Not run | Disabled if probe fails | **Capability-failing (expected)** |
| >= 20 | Untested, warning; peer range excludes npm install | Not run | Source `-e` only; allowed only if probe passes; **UNTESTED OMP VERSION** | **Untested-with-warning (source only)** |
| Any version where import, `resolveJudge`, settings, methods, primary model, or answer-shape checks fail | Core report still works | Fails | **Reduced ranking** | **Capability-failing** |

`npm run check` passing is not proof that the full extension runtime works on each OS. The remote CI
matrix runs the deterministic suite on Windows, macOS, and Linux; full runtime was exercised on
Windows only. See [docs/compatibility.md](docs/compatibility.md).

OMP can consume Claude plugin content, but this is an OMP extension module that imports OMP/Pi host
packages. It is not a Claude Code extension and makes no Claude compatibility claim.

## Limitations

- **Static-only in both modes.** No git, `gh`, shell, tests, builds, or runtime checks. This prevents
  project code execution but loses evidence. Each strict-mode recommendation's next prompt starts
  with its own verification step.
- **Heuristic scores are not probabilities or calibrated risk.** They are a transparent ranking aid.
- **Citations can be wrong.** A verified quote proves the cited lines exist; it does not prove the
  interpretation or that the finding matters. Unverified findings are framed as things to verify.
- **Reduced mode is not Jev.** Headless, no UI, no credentials, declined consent, capability failure,
  missing answer id, missing attribution, timeout, or same-family route → labelled reduced ranking on
  checked evidence and the main model; no invented probabilities, backends, or usage.
- **Jev probabilities are not calibrated for this project's thresholds.** They are TypeSafe's
  calibrated judgments in general, combined with provisional weights tuned on dev fixtures only.
- **`/genie-run` is TUI-only** and requires a prior strict-mode report in the same session. Headless
  users copy the prompt.
- **Evaluation is not calibration.** The v2 held-out run (4 fixtures, 45 seeded issues, 3 repetitions)
  found Genie+Jev recall@3 **53.3%** vs the plain prompt's **20.0%**, but unsupported-citation rate
  **0% vs 0%** and cost **3.57×** the baseline. It failed 2 of the 3 pre-registered criteria. Genie
  without Jev scored slightly higher recall (57.8%) at higher cost. Genie+Jev is not announced as
  measurably more useful; the result is mixed/negative. A later audit found the v2 clean control
  contained real defects and the decoys overlapped seeded issues, so the v2 clean-control and
  precision rows are **not usable**. Exact recall and cost remain. See
  [docs/evals-v2-audit.md](docs/evals-v2-audit.md) and [docs/evals.md](docs/evals.md).
- **The v3 citation-instructed baseline wins.** On the v3 held-out synthetic suite, a plain prompt
  that asked for file and line citations (A+) scored **93.3%** exact recall@3 at **$0.003809/run**;
  Genie+Jev scored **64.4%** at **$0.015930**, and Genie without Jev **51.1%** at **$0.018282**.
  Jev passed its own pre-registered criteria versus Genie without Jev (clean-control padding 9 → 1,
  recall +13.3 pp, cost under $0.03, citations no worse), but the strict pipeline is **not** a measured
  discovery improvement over a citation-instructed prompt. Do not announce it as one. See
  [docs/evals.md](docs/evals.md).
- **A+ plus the Jev gate failed the v4 recall bar.** Gating A+ output cut clean-control
  recommendations from 15 to 0, but exact recall fell from **96.0% to 82.7%** (pre-registered FAIL;
  the bar was within 5 percentage points). Strict mode is therefore opt-in, and the thresholds were
  not retuned. See [docs/evals-v4.md](docs/evals-v4.md).
- **Platform testing.** Deterministic CI runs on Windows, macOS, and Linux. Full extension runtime was
  exercised on Windows only.

## Development

Requires Node.js 22+ for tests (`--experimental-strip-types`) and Bun 1.4.4+ for OMP itself.

```sh
npm ci
npm run check          # typecheck + deterministic tests
```

Opt-in live checks (model-backed; not CI):

```sh
GENIE_SAFETY_EVAL=1 npm run safety:live   # marker fixture, no execution
GENIE_LIVE_EVAL=1 npm run eval:live       # older 9-fixture Genie vs plain-prompt baseline
GENIE_V2_EVAL=1 GENIE_V2_SPLIT=dev GENIE_V2_REPS=1 node --experimental-strip-types scripts/eval-v2.ts
GENIE_V3_EVAL=1 GENIE_V3_SPLIT=heldout GENIE_V3_REPS=3 node --experimental-strip-types scripts/eval-v3.ts
```

The v3 harness creates the eval-only consent marker under `.cache/genie-consent`, which the evidence
reader denies. The v2, v3, and older live harnesses invoke `/genie --strict` for their Genie arms;
arm names and recorded numbers are unchanged. The hindsight run and public pins are documented in
[`docs/evals-v3-hindsight.md`](docs/evals-v3-hindsight.md).

PowerShell: set `$env:GENIE_SAFETY_EVAL = "1"` or `$env:GENIE_LIVE_EVAL = "1"` first. Live runs use
`omp --auto-approve` on disposable temp copies, keep output outside the fixture, and are not part of
CI. The safety check proves the extension's tool restriction, not that a model is obedient.

- [docs/architecture.md](docs/architecture.md) — flow, APIs, execution safety, privacy, scoring,
  failure handling
- [docs/typesafe.md](docs/typesafe.md) — Jev route, credential setup, limits, doctor
- [docs/compatibility.md](docs/compatibility.md) — tested/probe/untested/capability-failing record
- [docs/verification.md](docs/verification.md) — historical Phase 0 plus hardening update
- [docs/evals.md](docs/evals.md) — fixture suite and actual results
- [docs/evals-v2-plan.md](docs/evals-v2-plan.md) — pre-registered v2 criteria and fixtures
- [docs/evals-v2-audit.md](docs/evals-v2-audit.md) — clean-control and decoy audit
- [docs/evals-v3-plan.md](docs/evals-v3-plan.md) — pre-registered v3 criteria
- [docs/evals-v3-tuning.md](docs/evals-v3-tuning.md) — dev-only gate selection
- [docs/evals-v3-hindsight.md](docs/evals-v3-hindsight.md) — public-repo hindsight set
- [docs/evals-v4.md](docs/evals-v4.md) — A+ plus Jev gate result (pre-registered FAIL)
- [CONTRIBUTING.md](CONTRIBUTING.md) — contribution rules

## Licence

MIT. OMP is MIT. No code or text was copied from the unlicensed Genie-Prompt project. Dependency
licences are listed in [CONTRIBUTING.md](CONTRIBUTING.md).
