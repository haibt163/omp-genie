# Evaluation v4 — A+ plus the existing Jev gate

Pre-registered plan: [`docs/evals-v4-plan.md`](evals-v4-plan.md), committed before any run
(`65115c8`). Harness: `scripts/eval-v3.ts` A+G arm plus the evaluation-only bridge
`scripts/eval-v4-gate.ts` (`b6e2b392`). Run artifact:
`evals/.runs/v3-2026-11-29T16-25-23-024Z.jsonl` (gitignored).

## Result in one paragraph

**FAIL.** A+G cut clean-control padding from 15 recommendations to 0 and cost **$0.004719/run**, but
exact file+line recall fell from **96.0% to 82.7%** (−13.3 percentage points). The pre-registered
limit was 5 points. File-only recall stayed high (97.3% vs 96.0%), so the gate kept file-level
coverage but dropped recommendations whose line ranges matched seeded issues. Per the pre-registered
decision rule, this is a negative result: stop further evaluation work until there is a different
reason for Genie's structure to exist. Do not simplify Genie toward A+G.

## Design

- **A+**: the v3 plain prompt plus a citation requirement, rerun under the same conditions.
- **A+G**: run A+ first, parse its three recommendations into Genie candidates, then pass them
  through the existing `rankCandidates` path. Reused unchanged: `src/evidence.ts` verification,
  `src/context.ts` windows, `src/jev.ts` six questions, duplicate clustering, and `JEV_GATE` in
  `src/scoring.ts`. No new discovery prompt, no new question, no threshold change.
- **Adapter**: each A+ section becomes one candidate. The full section text (markdown-stripped,
  capped at 800 characters) is the claim; up to six file:line citations become evidence; the quote
  is read from the cited range and checked by the existing verifier. This is mechanically derived
  from A+'s own citation and is a stated limit.
- **Fixtures**: the three v3 held-out seeded fixtures (`metrics-agent`, `webhook-relay`,
  `image-pipeline`) plus the corrected clean control (`clean-tool`).
- **Model and caps**: `dolphin/deepseek-ai/DeepSeek-V4.1-Flash`, OMP 19.3.0, `--max-cost 0.30
  --max-time 300` per process, five repetitions per arm per fixture. All 40 runs completed; no
  timeout or non-zero exit.
- **Thresholds**: `JEV_GATE` fixed at real defect ≥ 0.90, quote support ≥ 0.30, project-specific
  ≥ 0.50, generic ≤ 0.30, actionable soon ≥ 0.50. No retuning.

## Results

Denominator for seeded recall: 3 fixtures × 5 repetitions × 5 seeded issues = 75 issue-repetitions.

| Metric | A+ | A+G | Pre-registered criterion |
| --- | ---: | ---: | --- |
| exact file+line recall@3 | **72/75 = 96.0%** | 62/75 = 82.7% | a. within 5 pp of A+: **FAIL** (−13.3 pp; bar was 91.0%) |
| file-only recall@3 | 72/75 = 96.0% | **73/75 = 97.3%** | not gating |
| clean-control recommendations (5 runs) | 15 | **0** | b. cut by ≥ 50%: **PASS** (100% cut) |
| decoy false positives (manual) | 0 | 0 | c. no higher than A+: **PASS** |
| unsupported citations | 0/265 = 0.0% | 0/136 = 0.0% | c. no higher than A+: **PASS** |
| runs with fewer than three recommendations | 0/20 | 13/20 | reported, not gating |
| runs with zero recommendations | 0/20 | 5/20 | reported, not gating |
| mean cost per run | $0.004968 | **$0.004719** | d. at most $0.010: **PASS** |
| mean wall time per run | 26.0 s | 27.3 s | reported |
| total cost, 20 runs | $0.099354 | $0.094372 | reported |

**Overall: FAIL (1/4 gating criteria failed; b, c, and d passed).**

Per fixture:

| Fixture | A+ exact | A+G exact | A+ file-only | A+G file-only | A+ recs | A+G recs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `metrics-agent` | 22/25 | 19/25 | 22/25 | 23/25 | 15 | 12 |
| `webhook-relay` | 25/25 | 25/25 | 25/25 | 25/25 | 15 | 15 |
| `image-pipeline` | 25/25 | 18/25 | 25/25 | 25/25 | 15 | 8 |
| `clean-tool` (0 seeded) | — | — | — | — | 15 | **0** |

All 13 A+G runs with fewer than three recommendations and all five zero-recommendation runs are
accounted for: 8 seeded runs returned one or two recommendations, and the 5 `clean-tool` runs
returned zero. No A+G run returned more than three.

## Why criterion a failed

The gate removed 10 of A+'s 45 seeded recommendations (35 remained) and lost 10 exact hits
(72 → 62). File-only coverage did not fall (72 → 73): the recommendations A+G kept still cite the
right files for nearly every issue, but the dropped recommendations carried the line ranges that
overlapped the seeded defects. Examples:

- `image-pipeline` rep 5: A+ 5/5 exact with 3 recommendations; A+G 2/5 exact with 1 recommendation,
  but 5/5 file-only.
- `image-pipeline` rep 3: A+ 5/5 exact; A+G 3/5 exact with 1 recommendation, 5/5 file-only.
- `metrics-agent` rep 5: A+ 5/5 exact; A+G 2/5 exact with 2 recommendations, 4/5 file-only.

This is a filtering loss, not a discovery loss. A+G can only remove what A+ found.

The harness did not retain per-rejected-observation Jev probabilities, so the exact threshold that
rejected each dropped recommendation is not recorded. [INFERENCE] The likely cause is the 0.90
real-defect bar applied to long, multi-issue A+ recommendation bundles: a bundle can contain a real
defect while its overall claim/evidence mix scores below the bar. That mechanism is not proven by
this run.

## Decoy false positives (manual)

Automated decoy citations were 6 for A+ and 4 for A+G. Manual reading found **0 false positives in
both arms**:

- A+ cited `Image.LANCZOS` as a minor deprecation/alias note, explicitly "not top-3" or "minor, not
  worth a slot"; it did not claim the constant is a defect.
- A+ cited the clean-tool `TODO` and `ignore_errors=True` as evidence for missing stdin and
  annotation coverage, not as defects.
- A+G cited `pipeline.py:12-13` as evidence that `resize()` is unused, not that `Image.LANCZOS` is
  wrong.

## Earlier C' zero-recommendation runs

From the valid v3 combined rows (`evals/.runs/v3-combined.jsonl`, corrected `clean-tool`):

| C' fixture | Runs | Recommendations |
| --- | ---: | --- |
| `metrics-agent`, `webhook-relay`, `image-pipeline` | 9 | 3, 3, 3 each |
| `clean-tool` | 3 | 0, 1, 0 |

**All three C' runs with fewer than three recommendations, and both zero-recommendation runs, were
on the clean control.** No seeded C' run abstained. VERIFIED from the stored rows.

## Limits

- The same three held-out fixtures are reused from v3 and are no longer blind.
- One cheap chat model only; no second model is available.
- Fixtures are synthetic.
- The clean-control result measures restraint (padding), not false-claim accuracy. A+ `clean-tool`
  recommendations were real future-work suggestions, not invented defects.
- A+G's quote is derived from A+'s cited range, so Jev's quote-support question is mechanically
  satisfied more often than a hand-written quote would be. The real-defect question is the effective
  filter.
- The adapter maps a whole A+ section (capped at 800 characters) to one claim and at most six
  citations to evidence. A kept recommendation with more than six citations can lose later line
  ranges; the 800-character cap can also cut the part of the claim that carries the exact defect.
  Some of the exact-recall loss may therefore be adapter-induced. A different representation was not
  tested, and this run does not isolate adapter loss from gate loss.
- Per-rejected Jev probabilities were not retained.
- OMP 19.3.0 is still labelled **UNTESTED OMP VERSION** for the Jev adapter; capability checks passed.

## Spend

| Item | Spend |
| --- | ---: |
| A+ 20 runs | $0.099354 |
| A+G 20 runs | $0.094372 |
| **v4 measured total** | **$0.193726** |
| Live TUI `/genie doctor` (one fixed Jev request) | $0.000018 |
| Gate wiring smoke test (one Jev request) | $0.000045 |
| **Total recorded for this task** | **$0.193789** |

Under the **$1.50** cap. No v3 rerun was made. A+G cost includes the A+ process plus the gate
process; Jev's reported cost is added by the harness because OMP session totals exclude it.

## Verdict and decision

| Criterion | Result |
| --- | --- |
| a. A+G exact recall within 5 pp of A+ | **FAIL**: 82.7% vs 96.0% (−13.3 pp; bar 91.0%) |
| b. Clean-control recommendations cut by ≥ 50% | **PASS**: 15 → 0 (100%) |
| c. Decoy FPs and unsupported citations no higher than A+ | **PASS**: 0 vs 0; 0.0% vs 0.0% |
| d. Mean cost ≤ $0.010/run | **PASS**: $0.004719 |

**Overall: FAIL.**

Per the pre-registered decision rule: **stop further evaluation work until there is a different
reason for Genie's structure to exist. Do not propose new experiments to rescue this result.** A+
remains the strongest measured path (96.0% exact at $0.004968/run in this run). The Jev gate's
demonstrated value remains the v3 C' comparison against B, not this A+ comparison. A+G's clean-control
and cost results are real, but not at acceptable exact recall.
