# Evaluation v4 — pre-registered plan

Written **before** any v4 model run. This experiment asks one question only: can the existing Jev
abstention gate remove the plain citation prompt's clean-project padding without losing its recall,
at a cost near the plain prompt?

## Question

v3 measured A+ (plain prompt plus a citation requirement) at 93.3% exact file+line recall and
$0.003809/run, but A+ returned three recommendations on every clean-control run (9 recommendations
across 3 runs). C' (Genie + Jev with calibrated abstention) cut clean-control padding to 1 but fell
to 64.4% exact recall at $0.015930/run.

Does **A+ plus the existing Jev gate** keep A+'s seeded recall while cutting clean-control padding by
at least half, at no more than $0.010/run?

## Arms

Same model, same caps style as v3, same fixtures. Five repetitions per arm per fixture.

| Arm | Prompt | Jev | Gate |
| --- | --- | --- | --- |
| A+ | `Review this project and recommend the three most valuable next steps. For each recommendation, cite the file and line range that supports it.` | No | — |
| A+G | A+ first, then its three recommendations are parsed into Genie candidates and passed through the existing Jev machinery | Yes | `JEV_GATE` exactly as committed |

A+ is rerun now so both arms run under the same conditions.

### A+G definition (do not broaden)

1. Run A+ exactly as the A+ arm.
2. Parse the three A+ recommendations and their file:line citations into Genie candidate objects.
   This is the only new adapter. For each citation, the adapter reads the cited range and supplies
   the quote text that the existing local verifier checks. The quote is therefore mechanically
   derived from A+'s own citation; this is disclosed as a limit, not a hidden advantage.
3. Call the existing `rankCandidates` path with those candidates. This reuses, unchanged:
   - local citation verification (`src/evidence.ts`),
   - verified-citation context windows (`src/context.ts`),
   - the six Jev questions including real-defect and quote support (`src/jev.ts`),
   - duplicate clustering,
   - `JEV_GATE` and calibrated abstention (`src/scoring.ts`).
4. Do **not** generate new candidates, run the Genie discovery prompt, add lenses, retune
   thresholds, or call Jev directly with a new question set.

### Fixed thresholds

`JEV_GATE` in `src/scoring.ts` at the commit this plan is committed on:

- real defect ≥ 0.90
- quote support ≥ 0.30
- project-specific ≥ 0.50
- generic advice ≤ 0.30
- actionable soon ≥ 0.50

No retuning is allowed. Retuning on the held-out fixtures would invalidate the comparison.

## Fixtures

The three v3 held-out seeded fixtures plus the corrected clean control:

| Fixture | Split | Seeded issues | Decoys |
| --- | --- | ---: | --- |
| `metrics-agent` | heldout | 5 | 0 |
| `webhook-relay` | heldout | 5 | 0 |
| `image-pipeline` | heldout | 5 | 1 |
| `clean-tool` | heldout | 0 | 2 |

Each run gets a fresh temporary copy. The clean control is the corrected `clean-tool` fixture used
for the valid v3 rows, not the earlier defective version.

## Process and caps

- Model: `dolphin/deepseek-ai/DeepSeek-V4.1-Flash`.
- OMP: the installed version is recorded in the results.
- Per-process caps: `--max-cost 0.30 --max-time 300`, matching v3.
- Five repetitions per arm per fixture: 20 A+ runs and 20 A+G runs.
- Hard spend cap for the whole experiment: **$1.50**. The harness aborts if the projection or the
  accumulated actual spend exceeds the cap.
- The Windows process-tree kill path already in `scripts/eval-v3.ts` (commit `da84d6c`) is reused for
  every child process, including the A+ and gate processes of A+G.
- Raw JSONL and the summary stay under the gitignored `evals/.runs/`.

## Metrics

Scored from the first three rendered recommendations after the gate.

- **Exact file+line recall@3:** seeded issues hit by a recommendation whose cited range overlaps the
  ground-truth range, divided by seeded issues across the three seeded fixtures and five repetitions.
- **File-only recall@3:** the same, ignoring line ranges.
- **Clean-control recommendations:** the number of recommendations on `clean-tool` (padding proxy).
- **Decoy false positives:** manual adjudication of recommendations whose central claim is that a
  listed harmless decoy is a defect. Automated decoy citations are reported separately and are not
  false positives.
- **Unsupported citations:** path missing/outside the project, range outside the file, or a Genie
  `quote did not match the cited range` line. Same verifier for both arms.
- **Runs with fewer than three recommendations; runs with zero recommendations.**
- **Mean cost per run and mean wall time per run.** A+G cost includes the A+ process and the gate
  process; A+G wall time includes both.

Also report the v3 C' zero-recommendation fixtures from the existing valid rows, to confirm whether
those abstentions were confined to the clean control.

## Pre-registered criteria (A+G versus A+)

1. **Recall:** A+G exact recall@3 is within **5 percentage points** of A+ (A+G ≥ A+ − 5 pp).
2. **Padding:** A+G clean-control recommendations are at least **50% lower** than A+.
3. **False positives:** A+G decoy false positives and unsupported citations are **no higher** than
   A+.
4. **Cost:** A+G mean cost per run is at most **$0.010**.

**Overall PASS only if all four criteria hold.** A criterion that cannot be evaluated is reported as
not evaluable, not as a pass. No post-hoc reinterpretation.

## Decision rule written before the run

- **PASS:** recommend simplifying Genie toward "citation prompt + Jev abstention gate" as the main
  path. Propose the change as a small diff in the same PR description; do not make large refactors
  yet.
- **FAIL:** say so plainly and recommend stopping further eval work until there is a different
  reason for Genie's structure to exist. Do not propose new experiments to rescue the result.

## Known limits (must be stated in the results)

- The same three held-out fixtures are reused from v3; they are no longer blind.
- One cheap chat model only; no second model is available.
- Fixtures are synthetic.
- The clean-control result measures restraint (padding), not false-claim accuracy.
- A+G's quote is derived from A+'s cited range, so Jev's quote-support question is mechanically
  satisfied more often than a hand-written quote would be. The real-defect gate is the effective
  filter; this is disclosed.
- A+G is not a new discovery pipeline. It can only filter what A+ found.

## Budget

v3 actuals: A+ $0.003809/run, C' $0.015930/run. A+G is one A+ process plus one Jev-only gate
process; the v3 C' run bundled main-model discovery and Jev in one process, so A+G is projected
between A+ and C'.

| Item | Runs | Estimate |
| --- | ---: | ---: |
| A+ rerun, 4 fixtures × 5 reps | 20 | $0.08 |
| A+G, 4 fixtures × 5 reps | 20 | $0.16 |
| **Projected total** | | **$0.24** |

Hard aggregate cap: **$1.50**. Reported spend is the sum of actual usage, not the cap.
