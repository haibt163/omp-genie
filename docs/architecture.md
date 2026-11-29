# OMP Genie architecture

Status: implemented and hardened for pre-announcement. Tested host: OMP 19.2.1 on Windows.
Compatibility record: [`compatibility.md`](./compatibility.md). Historical Phase 0 evidence:
[`verification.md`](./verification.md).

## 1. Product boundary

Genie is a user-invoked OMP extension that answers one question:

> Given this project and what its owner appears to be trying to do, what deserves attention next,
> and what exact prompt should I run to investigate or address it?

It is not a code reviewer, task runner, autonomous agent, Jev wrapper, MCP server, or replacement for
OMP's tools. Both modes are static-only. Default `/genie` sends a citation-requiring prompt to the
main model; `/genie --strict` runs the structured discovery pipeline with the opt-in Jev gate. Neither
runs project scripts, tests, builds, package managers, git, or `gh`, and neither edits, commits,
pushes, or opens PRs.

## 2. Flow

```mermaid
flowchart TD
    U["User: /genie [--strict] [focus]"] --> S["Snapshot active tools"]
    S --> M{"--strict?"}
    M -- no --> R["Set read/grep/glob"]
    R --> V{"Active set exactly allowed and no genie_rank?"}
    V -- no --> F["Restore snapshot; refuse to start"]
    V -- yes --> T["Normal OMP turn: citation prompt"]
    T --> A["Main model returns 3 recommendations with file:line"]
    A --> Z["Restore original active tools"]
    M -- yes --> R2["Set read/grep/glob/genie_rank"]
    R2 --> V2{"Active set exactly allowed?"}
    V2 -- no --> F
    V2 -- yes --> T2["Normal OMP turn: structured discovery prompt"]
    T2 --> G["Main model reads files and sweeps nine lenses"]
    G --> Q{"Material ambiguity?"}
    Q -- yes --> ASK["Ask one focused question; stop"]
    Q -- no --> K["Up to 25 raw observations -> genie_rank"]
    K --> C["Validate shape, limits, citations"]
    C --> H["Verified citation windows + local sanitisation + 32 KiB per Jev batch"]
    H --> J{"TUI/eval consent + Jev capability + credentials?"}
    J -- yes --> X["Consent dialog -> Jev triage (incl. real defect) + duplicate pass -> calibrated gate -> actual backend/usage"]
    J -- no --> D["Reduced ranking: evidence + main model, labelled"]
    X --> O["Rank in code; dedupe clusters; gate; up to 3"]
    D --> O
    O --> P["Custom genie-report row + exact prompts"]
    P --> Z
```

## 3. Host APIs

All citations refer to the installed OMP 19.2.1 source. The extension is an OMP/Pi module, not a
Claude Code extension.

| Need | API | Evidence | Compatibility |
| --- | --- | --- | --- |
| Register commands | `pi.registerCommand(name, { handler })` | `types.ts:1859-1863`, `2098-2107` | Public |
| Start a normal turn | `pi.sendUserMessage(text, { attribution: "agent" })` when idle | `docs/extensions.md:399-408`; `agent-session.ts:11664-11715` | Public; verified |
| Register ranking tool | `pi.registerTool(...)`; `execute(..., ctx)` | `types.ts:1052-1101` | Public |
| Read active tools | `pi.getActiveTools()` | `types.ts:2248-2255` | Public; verified |
| Restrict active tools | `pi.setActiveTools(names)` | `types.ts:2248-2255`; `session-tools.ts:1503-1600` | Public; verified live |
| Block a tool call | `pi.on("tool_call", handler)` returning `{ block, reason }` | `types.ts:1725-1780`; `shared-events.ts:345-366` | Public; verified in tests |
| Read host version | `pi.pi.VERSION` | injected package exports; `extensibility/extensions/types.ts:1944` | Public; verified live |
| Read project paths | `ctx.cwd` | `types.ts:838-839` | Public |
| Consent / picker | `ctx.ui.confirm` / `ctx.ui.select`; gate on `ctx.mode === "tui" && ctx.hasUI` | `types.ts:393-394`, `825-849`; `docs/extensions.md:1044-1049`, `1245-1247` | Public; TUI only |
| Resolve/inspect Jev | `resolveJudge({settings, registry, sessionModel, sessionId, purpose})` | `judgment/index.ts:459-461`; `JudgeDeps` `97-135` | Internal package export; capability-gated |
| Live settings | `ctx.modelRegistry.mirrorInputs().settings` | `model-registry.ts:881-883` | Public accessor returning internal shape |
| Jev primary/fallbacks | `primaryModel()`; `config/model-resolver.resolveRoleChain`, `config/model-roles.roleCandidatePool` | `judgment/index.ts:567-574`; `model-resolver.ts:1847-1883` | Internal; fallback list degrades to text |
| One Jev request | `judge.withCandidate(...)` / `judge.judge({state, questions})` | `judgment/index.ts:510-578`; `ai/judgment/types.ts:116-143` | Internal; capability-gated |
| Actual backend + usage | `JudgmentResult { api, provider, model, answers, usage }` | `judgment/index.ts:1023-1029` | Required for attribution |

**Version boundary.** Core extension APIs were tested on 19.2.1. The Jev adapter is not gated by a
version regex. It is allowed only when every runtime capability check passes. Anything else uses a
labelled reduced ranking with a visible reason; the core report still works. An untested OMP version
is allowed through the same checks but is labelled **UNTESTED OMP VERSION** in the dialog and report.

## 4. Execution safety

`src/safety.ts` owns the policy:

```text
STATIC_TOOL_ALLOWLIST = read, grep, glob
+ genie_rank
```

OMP 19.2.1 may also add host-managed command tools (`resolve`, `reject`, `propose`, `report_issue`).
They do not run project code. Anything else in the active set after `setActiveTools` is a failure:
Genie restores the snapshot and refuses to start.

Deliberately excluded: `bash`, `eval` (Python/JS), `debug`, `task`, `wait`, `lsp`, `find`,
`web_search`, `write`, `edit`, `ast_edit`, `github`, `checkpoint`, `rewind`, `security_scan`, memory
tools, MCP tools, and all extension tools. `read` can open archives/databases in-process; it does not
execute project code.

`src/extension.ts` snapshots the exact active set before every run and restores it after:

- terminal `agent_end` (`willContinue` and `awaitingAsyncWork` are false), including a user Abort/Esc:
  OMP closes the run and emits a terminal `agent_end` after the abort unwinds;
- `sendUserMessage` failure;
- `session_clear`;
- `session_before_switch`, `session_before_branch`, `session_before_tree` (the transition is
  cancelled if restoration fails);
- `session_shutdown`.

The restore uses the snapshot, so a tool the user had enabled is not removed. A `tool_call` guard
blocks a non-allowlisted tool even if it is somehow invoked; the host-special check is an own-property
`=== true` test, so inherited names such as `constructor` cannot pass. The same guard blocks `read`,
`grep`, and `glob` calls whose path is outside the project or matches the credential/secret denylist
(`.env*`, private keys, `.ssh`/`.aws`/`.gnupg`/`.kube` stores, credential files, build output).
Explicit `read`/`grep` paths and `glob` literal prefixes are resolved through symlinks/junctions
before the call, so an alias into a denied directory or outside the project is blocked. A `grep` or
`glob` result that still names a denied path is replaced with an error notice. `genie_rank` itself
uses `approval: "read"` and has no filesystem write path.

## 5. Command behaviour

### `/genie [--strict] [focus]`

- Main session only. Unknown options/focus rejected; no turn starts.
- `--strict` selects the structured pipeline. Without it, the default citation prompt is sent.
- `await ctx.waitForIdle()`.
- Reject a second concurrent Genie run in the same session.
- Parse focus: empty/all or one of `architecture`, `security`, `performance`, `roadmap`, `tests`,
  `dependencies`. Focus only affects strict mode.
- Default: set `read`, `grep`, `glob`; fail closed if `genie_rank` or any execution-capable tool
  remains active; send `CITATION_PROMPT`.
- Strict: load `prompts/genie.md` + `prompts/rubric.md`, inject focus; set `read`, `grep`, `glob`,
  `genie_rank`; fail closed if anything unexpected remains or `genie_rank` is missing.
- Send the prompt through `pi.sendUserMessage`. On failure, delete the run and restore.
- On terminal end, restore and delete the run.

### `/genie-run [1-3]`

- Main session, TUI only, requires a prior strict-mode report in the same session.
- With an index, use it. Without, show `ctx.ui.select` over the top-three titles.
- Send the exact stored prompt through `pi.sendUserMessage`. This is the user explicitly running a
  prompt; it is not Genie executing a recommendation and it uses the user's current tools/approval
  policy.
- The last report is held in memory keyed by session id and cleared on switch/clear/shutdown. It is
  not persisted.

## 6. Evidence gathering

In strict mode, `prompts/genie.md` instructs the main model to:

1. Read the project's self-description first: `README*`, docs/roadmap, package manifests, and release
   or test process files.
2. State apparent goals in about three lines and distinguish inspected sources from unavailable ones.
   If an ambiguity would materially change the recommendation, ask one focused question and stop.
3. Sweep nine fixed lenses: correctness, security, architecture, performance, tests/CI, documentation,
   dependencies, roadmap/intent, release/operations. Each is `finding`, `no_finding`,
   `not_inspected`, or `not_applicable`.
4. Propose up to 25 raw, project-specific, evidence-backed observations. Generic advice is penalised.
5. Call `genie_rank` exactly once.
6. Present the tool's report; do not re-rank or add findings.

Static mode has no git, `gh`, shell, tests, builds, or network. The model must mark those lenses
`not_inspected` and cannot claim commit history, issue metadata, or a passing test as evidence. This
is a real loss compared with a tool-capable turn.

## 7. Observation validation

`genie_rank` rejects malformed input with a specific correction message and `isError: true`. Limits:

| Field | Limit |
| --- | --- |
| Observations | 0–25 |
| Goals summary | 1–1200 chars |
| Lens entries | exactly 9, one per lens |
| Title | 1–160 chars |
| Observed / why it matters / verify-or-do | 1–800 chars each |
| Evidence items per observation | 0–6 |
| Evidence quote | ≤400 chars |
| Next prompt | 1–4000 chars |
| Owner-decision question | 8–400 chars, 2–5 options |
| What would change ranking | 1–500 chars |

### Citation checks

For evidence items of kind `file`, the tool resolves against `ctx.cwd`, rejects absolute paths outside
it, `..` escapes, symlink escapes, and sensitive/bulky roots (`.git`, `node_modules`, build output,
`.env*`, private keys, credential stores, `secrets.*`, `.npmrc`, `.netrc`, etc.). It reads at most
1 MiB per file and 4 MiB total per call, rejects binary/NUL content, checks line bounds, and requires a
whitespace-normalised quote match inside the cited range.

A candidate with any `missing`/`out_of_range`/`excluded`/`quote_mismatch` item becomes
**CONFLICTING / INSUFFICIENT**. No verified file item means **UNVERIFIED**. Only verified content (or
verified ranges when no quote is available) with no failures can be **VERIFIED**.

## 8. Sanitisation and disclosure

Genie sanitises its own payload; OMP's secret subsystem is not reused.

- **Never sent to Jev:** conversation, full files, tool transcripts, raw `nextPrompt`, system
  prompts, images, binary content, credentials, endpoint secrets.
- **Sent per triage batch:** project goals, focus, assumptions, and up to 8 observations with id,
  title, lens, claim, why-it-matters, sanitised evidence path/line/quote, and a short verified
  context window (at most three lines each side, 600 characters per window, 1,200 per observation).
- **Sent in the duplicate pass:** project goals, observation ids/titles/lenses only.
- **Limits:** one sanitised batch (including context) is rejected above 32 KiB. TypeSafe's request
  limit is 64k tokens per request and 32k per question; batches are capped at 8 observations.
- **Context eligibility:** only citations whose local check is `verified` or `range_only` get a
  window. Denied paths, unreadable files, binaries, and files over 1 MiB are skipped.
- **Path exclusions:** `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`,
  `.npmrc`, `.pypirc`, `.netrc`, `secrets.*`, `.ssh/`, `.aws/`, `.gnupg/`, `.kube/`, `.git/`,
  `node_modules/`, build output, binary/oversize files.
- **Content redaction:** common token/key formats, JWTs, Bearer headers, PEM blocks, connection URLs
  with passwords, and conservative password/secret/token assignments. This is best-effort; false
  positives and negatives are possible.
- The report and dialog show the primary route and sanitised endpoint host, never a credential.

## 9. Consent

One rule everywhere: **no Jev transmission without affirmative consent through an available
interactive mechanism, otherwise rank in reduced mode and send nothing.**

- Requires `ctx.mode === "tui" && ctx.hasUI` and an affirmative `ctx.ui.confirm`.
- The dialog names the primary provider/model/API and sanitised endpoint host, lists configured
  fallback candidates when enumerable, states where OMP takes them when not, lists observation count,
  request count, evidence categories, and approximate sanitised bytes, and says another provider may
  answer.
- Declined, no UI, headless, RPC, ACP, no credentials, same-family route, capability failure, missing
  answers, missing attribution, or error: **reduced ranking** with a short reason; no invented
  probabilities.
- The actual returned provider/model/API is reported; the primary in the dialog is not assumed to be
  the answerer.
- `/genie --strict` is not consent to send evidence to an additional provider.
- **Eval-only exception:** `GENIE_EVAL_CONSENT=1` plus a marker at `.cache/genie-consent` in a cwd
  under the OS temp directory. Both are required; a normal project cannot trigger it. `.cache` is a
  denied evidence directory, so the marker is not readable as project content. The report labels the
  run as harness consent.

## 10. Jev adapter

`src/judge.ts` owns every internal OMP judgement dependency and all capability checks.

- Dynamic import `@oh-my-pi/pi-coding-agent/judgment`; a missing subpath must not break the extension.
- Require `resolveJudge`, live settings, a resolved handle, `withCandidate`/`judge`, `primaryModel`,
  and a provider/model/API/baseUrl.
- Round-trip the adapter's `noul` and `score` question/answer shapes through the interpreter.
- Refuse a primary in the active model's family.
- Enumerate fallbacks through the user's own settings:
  `config/model-roles.roleCandidatePool("judge", settings, registry)` and
  `config/model-resolver.resolveRoleChain("judge", settings, pool)`. If those internal subpaths are
  unavailable, keep the judge and show the textual route
  (`modelRoles.judge` → `retry.fallbackChains.judge` / role defaults → session-model fallback).
- Call `withCandidate` with one state and its question batch; report the returned `kind`
  (`native` / prompted).
- Require every expected answer id, plus non-empty `api`, `provider`, and `model`. Missing anything
  degrades the whole run to reduced mode; no partial probabilities are used.
- Report usage/cost returned by Jev and state that it is not in OMP's session ledger.
- On an untested OMP version, allow only if all checks pass and label **UNTESTED OMP VERSION**.

Jev questions per observation (six, batched at up to 8 observations):

- `noul`: is the claimed defect or material risk actually present, based on the quote and context?
- `noul`: is this materially specific to this project?
- `noul`: does the quoted evidence directly support the claim?
- `noul`: would this apply to almost any repository? (generic control)
- `noul`: can a maintainer verify and act on it in one session?
- `choice`: severity `low` / `medium` / `high` / `critical`, probability-weighted in code.

A separate duplicate pass asks one `choice` per observation after the first: which earlier
observation, if any, makes the same point? Code unions choices with probability ≥ 0.60 and keeps the
highest-ranked member.

### Calibrated abstention

After duplicate clustering, Jev-mode candidates must clear every threshold in
`src/scoring.ts:JEV_GATE`: real defect ≥ 0.90, quote support ≥ 0.30, project-specific ≥ 0.50,
generic ≤ 0.30, and actionable-soon ≥ 0.50. The thresholds are provisional, tuned on six seeded
development fixtures only, and are not calibrated risk.

Candidates below the bar are omitted. A run can return one, two, three, or zero recommendations; it
never pads to three. If no candidate clears the bar, the report says so explicitly. Reduced mode has
no probabilities and is not gated. The report discloses how many observations the bar rejected.

## 11. Scoring and classification

The real-defect probability is an admission gate, not a score component. Among admitted candidates,
Jev supplies 55 of 100 points; checked evidence 25; the main model keeps a reduced 20.

| Component | Weight | Source |
| --- | ---: | --- |
| Project-specific probability | 15 | Jev noul |
| Quote-support probability | 15 | Jev noul |
| Actionable-soon probability | 10 | Jev noul |
| Severity | 15 | Jev choice, probability-weighted |
| Evidence strength | 25 | Code, citation checks |
| Main model (impact/alignment/feasibility) | 20 | Main model |

Reduced mode (no Jev): evidence 40, main model 60.

Evidence strength: 5 = three or more verified quotes; 4 = two verified quotes; 3 = one verified quote
or two verified ranges; 2 = one verified range; 1 = no verified file citation.

**Generic cap:** Jev `generic ≥ 0.65` caps at 40 and is labelled independent. In reduced mode only,
`genericRisk ≥ 0.70` applies the same cap and is labelled self-assessment.

**Evidence support:** Jev `support ≤ 0.35` downgrades to **CONFLICTING / INSUFFICIENT**;
`0.35 < support < 0.50` downgrades to **UNVERIFIED**.

**Classification order:**

1. Valid `ownerDecision` and score ≥ 50 → **OWNER DECISION REQUIRED**.
2. Score ≥ 70 and Jev severity ≥ 0.60 (or impact ≥ 4 in reduced mode) → **MUST FIX / VERIFY NOW**.
3. Otherwise → **FUTURE WORK**.

The label is always **Priority score (heuristic)**. It is not a probability, expected value, or
calibrated risk. Weights are provisional and tuned on development fixtures only.

## 12. Output

At most the top three after duplicate clustering. The report contains:

- execution mode, OMP version, main model;
- focus, goals, assumptions, inspected/not-inspected lenses;
- Jev route/backend, request count, per-observation probabilities, usage, and duplicate clusters, or
  the reduced-mode reason;
- per recommendation: title, classification, evidence status, heuristic score and components,
  citations and checks, why it matters, verification step, exact next prompt, main-model confidence
  (self-assessment), remaining uncertainty, and what would change the ranking;
- a footer pointing to `/genie-run <n>` in the TUI and the heuristic disclaimer.

The tool also queues the same report as a custom `genie-report` row via `pi.sendMessage(...,
excludeFromContext: true)`, so the authoritative report is visible even if the model paraphrases.

## 13. Failure handling

| Failure | Behaviour |
| --- | --- |
| Unknown option/focus | Notify; no turn. |
| Concurrent Genie run | Notify; no second run. |
| Tool restriction fails or leaves an unexpected tool | Restore snapshot; refuse to start. |
| `sendUserMessage` rejected | Restore snapshot; notify. |
| Model asks a material question | One question, no ranking; user reruns. |
| No observations | "No evidence-backed observations met the bar"; no padding. |
| Invalid/oversize observation | Tool error with correction; model may retry once. |
| Citation failed | Downgrade; never claim verified; continue. |
| Jev import/settings/method/shape fail | Reduced ranking with capability reason. |
| Jev no credentials/model | Reduced ranking. |
| Consent declined/no UI | Reduced ranking; nothing sent. |
| Jev same family as active | Reduced ranking; not independent. |
| Jev partial/missing answer id | Whole run reduced; no invented probabilities. |
| Jev result missing provider/model/API | Whole run reduced; unattributed. |
| Jev timeout/error | Whole run reduced; reason shown. |
| Custom report row fails | Tool result still carries the report. |
| Restore fails on session transition | Cancel the transition and notify. |
| User abort | Abort propagation; terminal end restores. |

Reduced reports always label the reason and never show invented judge scores, backends,
probabilities, usage, or cost.

## 14. Privacy and side effects

- The main provider receives what the main model reads, as in any OMP turn.
- TypeSafe Jev receives only the sanitised, bounded observation payload, only after affirmative
  interactive consent (or the marked eval-only gate).
- Redaction is best-effort; it is not comprehensive secret detection.
- No telemetry, analytics, background timers, persistent recommendation database, or file writes.
- Local file reads are bounded, read-only, inside `ctx.cwd`, and never logged.
- In-memory last-result storage contains titles, classifications, exact prompts, and proposed commands.

## 15. Installation and compatibility

Source/local installation only; no npm publish.

1. One-off: `omp -e <repo>/src/extension.ts`.
2. Local plugin: `omp plugin install <repo-path>`; remove with `omp plugin uninstall omp-genie`.
3. Or copy into `<cwd>/.omp/extensions` / `~/.omp/agent/extensions`.

See [`compatibility.md`](./compatibility.md) for tested, expected-unverified, probe-passed,
untested-with-warning, and capability-failing versions.

No Claude Code compatibility claim. OMP can consume Claude plugin content, but extension modules
import OMP/Pi host packages.

## 16. Deliberately not built

No MCP server, vector database, orchestration framework, multi-agent system, Jev integration,
automatic repository changes, commits/PRs/deployments, background hooks/scheduled analysis,
persistent recommendation database/cache, separate auth/provider layer, telemetry, automatic
follow-up execution, or in-extension verification command execution.

## 17. Tests

Deterministic (no model):

- observation validation and limits;
- citation path/range/quote checks, symlink/escape/deny-list cases;
- secret pattern redaction and false-positive cases;
- size limits;
- scoring formula, evidence strength, generic cap, classification order;
- evidence-status downgrade and unverified prompt prefix;
- consent refusal/no-UI/reduced mode using a mocked Jev probe;
- answer-id validation, attribution rejection, endpoint host sanitisation;
- Jev batching, missing answers, duplicate clustering, usage;
- static allowlist parsing, fail-closed activation, tool-call blocking, restoration after
  completion/continue/abort/failure/switch;
- denied-path blocking and withheld grep/glob results;
- report sanitisation.

Host/live (opt-in):

- extension loads in `omp` and registers `/genie`, `/genie-run`, `/genie doctor`, `genie_rank`;
- default static-only run with a marker-writing fixture and `--auto-approve`;
- Jev capability probe on 19.2.1;
- `/genie doctor` and route probe on 19.3.0;
- Genie vs plain-prompt fixture suite.

Model-quality evaluation is opt-in. Fixtures and ground truth are separate; the harness must not let
Genie or the baseline read the answer key. Metrics and denominators are in [`evals.md`](./evals.md);
no statistical significance or calibration claims.
