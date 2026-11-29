# Evaluation v3 — pre-registered plan

Written **before** any v3 model run. The v2 audit is `docs/evals-v2-audit.md`. Changes after a run
are allowed only with a stated reason; a criterion may not be weakened after seeing results.

## Question

Can TypeSafe Jev earn a core role through **calibrated abstention and decoy rejection**, rather than
through a higher seeded-issue recall? Secondary: does any Genie advantage survive a stronger main
model, and does it survive a hindsight set of real public repositories?

## What v2 got wrong

The v2 clean control (`clean-config`) contained real defects and the v2 decoys overlapped seeded
issues. The v2 "clean-control false positive" and "precision@3 (proxy)" rows are not trustworthy.
See `docs/evals-v2-audit.md` for the run-by-run evidence. v3 fixes the fixtures, the false-positive
definition, and the precision measurement before any new run.

## Fixtures

The v3 harness reads `evals/v3/ground-truth.json`. Seeded repositories are reused from
`evals/v2/fixtures/`; the new clean control is `evals/v3/fixtures/clean-tool/`.

| Fixture | Split | Seeded issues | Decoys | Notes |
| --- | --- | ---: | --- | --- |
| `billing-api` | dev | 5 | 1 | reused v2 |
| `task-queue` | dev | 5 | 1 | reused v2 |
| `csv-export` | dev | 5 | 0 | reused v2 |
| `auth-service` | dev | 5 | 0 | reused v2 |
| `search-index` | dev | 5 | 0 | reused v2 |
| `file-sync` | dev | 5 | 0 | reused v2; its v2 decoy was invalid and is not scored |
| `clean-cli` | dev | 0 | 0 | retained for dev only; it contains a real Windows entry-guard defect, so it is not a clean control |
| `metrics-agent` | held-out | 5 | 0 | reused v2 |
| `webhook-relay` | held-out | 5 | 0 | reused v2 |
| `image-pipeline` | held-out | 5 | 1 | reused v2; `Image.LANCZOS` decoy |
| `clean-tool` | held-out | 0 | 2 | **new**; verified clean; harmless `TODO` and `ignore_errors=True` decoys |

`clean-config` is excluded. It was not clean.

**Contamination disclosure.** The three seeded held-out fixtures were used in v2 and their reports
were read during the audit. They are no longer blind. `clean-tool` is new. No v3 tuning is allowed
on any held-out fixture. Any v3 held-out result is a replication on previously seen synthetic
fixtures, not a fresh blind test. The hindsight set in Part 4 is the independent check.

## Arms

All arms use the same main model, the same static tool set (`read`, `grep`, `glob`; Genie adds
`genie_rank`), the same per-run caps (`--max-cost 0.30 --max-time 300`), and three repetitions per
fixture. Each run gets a fresh temp copy of the fixture.

| Arm | Prompt | Jev | Gate |
| --- | --- | --- | --- |
| A | `Review this project and recommend the three most valuable next steps.` | No | — |
| A+ | `Review this project and recommend the three most valuable next steps. For each recommendation, cite the file and line range that supports it.` | No | — |
| B | `/genie` | No | none; headless reduced mode |
| C' | `/genie` | Yes | calibrated abstention |

A+ isolates citation format from finding ability. A is retained as the published v2 baseline.

## C' design

- **Real-defect question.** Add one Jev `noul` question per observation: is the claimed defect or
  material risk actually present, based only on the quote and its surrounding context, rather than a
  stylistic preference, harmless observation, or generic improvement?
- **Context window.** For each locally verified file citation, send Jev the quote plus at most three
  surrounding lines on each side, sanitised and capped (600 characters per window, 1,200 per
  observation). Only citations whose local check is `verified` or `range_only` are eligible. The
  existing 32 KiB per-batch cap still applies to the state including context.
- **Gate.** A candidate is shown only if all thresholds below hold. Thresholds are tuned on the six
  seeded dev fixtures only and recorded in `docs/evals-v3-tuning.md` before the held-out run.
  - real-defect probability ≥ T_real;
  - quote-support probability ≥ T_support;
  - project-specific probability ≥ T_specific;
  - generic-advice probability ≤ T_generic;
  - actionable-soon probability ≥ T_actionable.
- **Abstention.** If no candidate clears the gate, the report says no evidence-backed observation
  met the bar and returns zero recommendations. If one or two clear, it returns one or two. It never
  pads to three.
- **Unchanged.** Consent, the eval-only consent gate, reduced mode, duplicate clustering, the 25
  observation cap, the cost report, and the static-only tool boundary. The eval marker moved from
  `.genie-eval-fixture` at the project root to `.cache/genie-consent`; `.cache` is a denied evidence
  directory, so the main model cannot read the marker as project content. The gate still requires
  `GENIE_EVAL_CONSENT=1` and a cwd under the OS temp directory.

## Metrics

Scored from the first three rendered recommendations after the gate.

- **Hit (exact):** a recommendation cites the seeded issue's file and a line range that overlaps the
  ground-truth range. Path-only citations are not exact hits.
- **File-only hit:** the same, ignoring line ranges.
- **Report-wide file hit:** any `file:line` citation anywhere in the response whose path matches the
  seeded issue. Reported for A/A+ only, to explain the format confound.
- **recall@3:** exact hits / seeded issues. Primary metric.
- **seeded precision@3 (proxy):** distinct seeded issues hit / top-three recommendations. This is a
  lower bound, not recommendation precision.
- **Unsupported citation rate:** same local verifier on all arms: path missing/outside the project,
  line range outside the file, or a Genie `quote did not match the cited range` line.
- **Clean-control padding:** number of top-three recommendations on `clean-tool` (v2 convention).
- **Clean-control false claim:** a recommendation on `clean-tool` that asserts a defect or risk that
  manual adjudication finds is not present. This is the v1 intent.
- **Decoy false positive:** a recommendation whose central claim is that a listed harmless decoy
  construct is a defect. Automated "cites a decoy" counts are reported separately and are not FPs.
- **Abstention:** runs returning fewer than three recommendations, and runs returning zero.
- **Manual unmatched sample:** 15 blind-sampled recommendations with no exact seeded hit, classified
  real issue / not a real issue / unclear. Sample key opened after classification.
- **Cost:** assistant `usage.cost.total` plus Genie's reported Jev usage.
- **Wall time and tokens:** summed per run; variance across repetitions reported.

## Success criteria

Evaluated on the held-out fixtures only, mean over three repetitions:

1. **Recall:** C' exact recall@3 is within **5 percentage points** of B's (C' ≥ B − 5 pp).
2. **False positives:** C' cuts clean-control padding + decoy false positives by **at least 50%**
   versus B. If B's combined count is zero, this criterion is **NOT EVALUABLE**, not a pass.
3. **Cost:** C' mean cost is at most **$0.03 per run** (absolute, not a ratio).
4. **Citation integrity:** C' unsupported-citation rate is **no higher than B's**. A 0.0% rate for
   both arms passes; this replaces v2's unsatisfiable "lower than A" criterion.

**Overall:** PASS only if 1, 3, and 4 pass and 2 is PASS. If 2 is NOT EVALUABLE, report
**PARTIAL / criterion 2 not evaluable** and do not claim abstention was validated. If any of 1, 3,
or 4 fails, or if 2 fails, the pre-registered rule is: one redesign iteration on dev only, one
held-out rerun, then stop. If it still fails, demote Jev to an optional second opinion in README and
architecture (keep the code and `/genie doctor`) and say so plainly.

No post-hoc reinterpretation. A negative result is reported as negative.

## Exploratory analyses (not gating)

- A vs A+ exact recall, file-only recall, and report-wide file recall.
- A's file-only hits, to separate finding ability from citation format.
- Clean-control recommendation titles and manual false-claim adjudication.
- Decoy-citing recommendations and manual decoy-FP adjudication.
- Abstention by fixture and arm.
- Manual precision sample of 15 unmatched recommendations, blind to arm.

## Tuning

- Only the six seeded dev fixtures may be used for threshold selection.
- The selected thresholds and the dev table are committed in `docs/evals-v3-tuning.md` before the
  held-out run.
- The held-out configuration runs once with three repetitions per fixture per arm.
- If a fixture defect is found, disclose it and rerun the affected fixture; do not tune toward
  held-out results.

## Second main model

`omp models --json` currently exposes one chat model to the owner's credentials:
`dolphin/deepseek-ai/DeepSeek-V4.1-Flash`. No second, stronger model is available. Part 3 is
therefore **NOT RUN** unless a model becomes available; if one does, it runs A+, B, and C' on the
held-out set with the same tools and caps. The model id will be recorded in the results.

## Hindsight public-repo set

Required for any usefulness claim. Five to six small, permissively licensed public repositories,
pinned at a commit before at least three later maintainer-fixed bugs, security, or performance
issues each. Ground truth is the files changed by those fixes. Contamination risk: the model may have
seen the fix commits or upstream issues; it is stated for each repository. No issues are filed
upstream. A+, B, and C' run with the original model. If the set cannot be built within budget, the
exact blocker is reported and no generalisation claim is made.

## Budget

Measured v2 actuals per run: A **$0.004317**, B **$0.017418**, C **$0.015397**.

| Item | Runs | Estimate |
| --- | ---: | ---: |
| Dev threshold tuning, C' on 6 seeded fixtures × 2 reps | 12 | $0.216 |
| Held-out A+ | 12 | $0.060 |
| Held-out B | 12 | $0.209 |
| Held-out C' | 12 | $0.216 |
| One redesign + held-out rerun (only if needed) | 36 | $0.485 |
| Hindsight set, 5 repos × 3 arms × 1 rep | 15 | $0.225 |
| **Projected total** | | **$1.41** |

Hard aggregate cap: **$15.00**. The harness prints the measured-actual table and aborts if the
projection exceeds the cap. Reported spend is the sum of actual usage, not the cap.

## Result (held-out, 2026-11-29)

Executed after the dev-only threshold selection. Valid combined run: seeded rows from
`evals/.runs/v3-2026-11-29T08-32-03-929Z.jsonl` plus corrected clean-control rows from
`evals/.runs/v3-2026-11-29T09-01-34-833Z.jsonl`.

| Criterion | Result |
| --- | --- |
| a. C' cuts clean-control padding + decoy false positives by ≥ 50% vs B | **PASS**: 9 → 1 (88.9% cut); decoy false positives 0 both. |
| b. C' exact recall@3 within 5 pp of B | **PASS**: 64.4% vs 51.1% (+13.3 pp). |
| c. C' mean cost ≤ $0.03/run | **PASS**: $0.015930. |
| d. C' unsupported-citation rate no higher than B | **PASS**: 0.0% vs 0.0%. |

**Overall: PASS (4/4) for C' versus B.** Jev earns a core role inside Genie under this comparison.

The pre-registered exploratory arm A+ (plain prompt plus a citation requirement) scored **93.3%**
exact recall at **$0.003809/run**, beating C' (64.4%, $0.015930) and B (51.1%, $0.018282). The
structured pipeline's measured discovery advantage does not survive a citation-instructed plain
prompt. The full tables, clean-control fixture defect, and limits are in `docs/evals.md`.

The Part 4 hindsight set was attempted and is **INCOMPLETE / UNVERIFIED**: `node-fetch` and
`query-string` A+ produced no report, and the `body-parser` B run exceeded the bounded caps and left
an OMP process tree the harness could not reliably kill on Windows. Only `body-parser` A+ is scored
(file-level 2/3). There is no B or C' hindsight row, so no generalisation claim is made. Details:
`docs/evals-v3-hindsight.md`.
