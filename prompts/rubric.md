# Genie rubric

This file is editable by users. The extension code enforces the limits, scoring formula,
classification order, and citation checks; this rubric explains what good input looks like.

Strict mode `/genie --strict` is static-only: `read`, `grep`, `glob`, and `genie_rank` are the only
project tools. Default `/genie` uses only `read`, `grep`, and `glob` and does not call Jev.
Git history, `gh`, shells, package managers, tests, builds, debuggers, subagents, MCP, and extension
tools are unavailable.

## Candidate fields

| Field | Meaning |
| --- | --- |
| `title` | Specific, short, project-named. Not "improve tests". |
| `lens` | One of the nine fixed lenses: `correctness`, `security`, `architecture`, `performance`, `tests_ci`, `documentation`, `dependencies`, `roadmap_intent`, `release_operations`. |
| `observed` | What was actually seen. No speculation presented as fact. |
| `evidence` | File citations with path, optional 1-based line range, optional exact quote. Non-file sources are allowed but are not locally verified. |
| `whyItMatters` | Consequence for this project's apparent goals, not a generic benefit. |
| `verifyOrDo` | The cheapest concrete check or action that would settle the finding. |
| `nextPrompt` | The exact prompt the user can run after verification. |
| `impact` | 1–5: consequence if true. |
| `alignment` | 1–5: connection to the project's stated/observed goals. |
| `feasibility` | 1–5: how practically the next step can be taken now. |
| `confidence` | 0–1 self-assessment. Not a calibrated probability. |
| `evidenceStatus` | `VERIFIED`, `UNVERIFIED`, or `CONFLICTING_INSUFFICIENT`. The tool may downgrade this. |
| `genericRisk` | 0–1 self-assessment that the advice would apply to almost any repository. |
| `ownerDecision` | Only for a genuine project-owner choice: a specific question and 2–5 real options. |
| `whatWouldChangeRanking` | A concrete observation or result that would move this candidate up or down. |

## Evidence standard

- A file citation is locally checked: the path must stay inside the project, the line range must
  exist, and a quote must match the cited range after whitespace normalisation.
- Any missing, excluded, unreadable, out-of-range, or mismatched file citation downgrades the
  candidate to **CONFLICTING / INSUFFICIENT**.
- No verified file citation means **UNVERIFIED**, even if the model says `VERIFIED`.
- Git, issue, and other sources are not verified by the extension. In static-only mode they are also
  unavailable, so a lens that depends on them is `not_inspected`, not `no_finding`.
- Do not cite generated/vendor trees, `.git`, `node_modules`, build output, credential files, or
  secrets.

## How the heuristic score is computed

Two modes exist. In **Jev mode**, TypeSafe Jev triages every observation and supplies most of the
ranking; in **reduced mode** (no consent, no UI, no key, capability failure, missing answer id, or
same-model-family answer) the report says so and ranks on checked evidence and the main model.

Jev mode, provisional weights (tuned on development fixtures only, never calibrated):

| Component | Weight | Source |
| --- | ---: | --- |
| Project-specific probability | 15 | Jev noul |
| Quote-support probability | 15 | Jev noul |
| Actionable-soon probability | 10 | Jev noul |
| Severity | 15 | Jev choice, probability-weighted |
| Evidence strength | 25 | Code, from citation checks |
| Main model (impact/alignment/feasibility) | 20 | Main model, reduced weight |

Reduced mode:

| Component | Weight | Source |
| --- | ---: | --- |
| Evidence strength | 40 | Code, from citation checks |
| Main model (impact/alignment/feasibility) | 60 | Main model |

Evidence strength:

- 5: three or more verified quotes;
- 4: two verified quotes;
- 3: one verified quote, or two verified ranges without quotes;
- 2: one verified range without a quote;
- 1: no verified file citation.

The label is always **Priority score (heuristic)**. It is not a probability or expected value.

## Generic-advice control

Jev is asked: "Would this recommendation apply to almost any repository, rather than being
materially specific to this project?"

- Jev probability ≥ 0.65 caps the score at 40.
- In reduced mode, a self-assessed `genericRisk` ≥ 0.70 caps it at 40, labelled as a self-assessment.

A generic item is future work, not a project-specific priority.

## Calibrated abstention

In Jev mode, a candidate is shown only if it clears every threshold in `src/scoring.ts:JEV_GATE`:
the claimed defect must be real, quote-supported, project-specific, actionable soon, and not generic.
The thresholds were tuned on the seeded development fixtures only and are not calibrated risk.

Candidates below the bar are omitted. A run can return one, two, three, or zero recommendations. The
extension does not pad to three and does not turn a below-bar observation into generic advice. Reduced
mode has no probabilities, so it is not gated; it keeps the labelled evidence/main-model ranking.

## Duplicate clustering

One additional Jev choice pass asks, for each observation after the first, which earlier observation
makes the same point. Code unions answers with choice probability ≥ 0.60 into clusters, keeps the
highest-ranked member, and records the duplicates on that recommendation. No model output is used as
a merge instruction.

## Classification

Code applies this order:

1. Valid `ownerDecision` and score ≥ 50 → **OWNER DECISION REQUIRED**.
2. Score ≥ 70 and Jev severity ≥ 0.60 (or main-model impact ≥ 4 in reduced mode) → **MUST FIX /
   VERIFY NOW**.
3. Otherwise → **FUTURE WORK**.

Difficulty alone never makes something an owner decision. Evidence status is separate:
**VERIFIED**, **UNVERIFIED**, or **CONFLICTING / INSUFFICIENT**. Unverified items are always framed
as something to verify, and their next prompt starts with the verification step.

## TypeSafe Jev triage

Jev is the primary ranker, not a secondary reviewer. It is requested only after affirmative
interactive consent and only with the sanitised, bounded observation payload. Its answers are shown
with the actual returned provider/model/API and usage. A missing answer id, missing attribution,
capability failure, timeout, or same-model-family answer degrades the whole run to reduced mode; no
partial or invented probabilities are used.

On an OMP version other than 19.2.1, Jev is allowed only if the capability probe passes and the
dialog/report say **UNTESTED OMP VERSION**.

## Output discipline

- At most three recommendations after duplicate clustering.
- No padding and no generic checklist.
- Exact next prompt, ready to copy.
- Separate main-model self-confidence, Jev probabilities, and the heuristic score.
- Never imply that agreement between models proves a finding.
- Never present the heuristic score or a Jev probability as calibrated for this project's decision
  thresholds.
