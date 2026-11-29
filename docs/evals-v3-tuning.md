# Evaluation v3 — dev threshold tuning

Pre-registration: `docs/evals-v3-plan.md`. This file records the **dev-only** threshold selection
before any held-out v3 run. No held-out fixture was used.

## Data

Six seeded development fixtures, one repetition each, arm C' (Genie + Jev with the gate disabled
only in the sense that every evaluation is captured in tool details). Run file:
`evals/.runs/v3-2026-11-29T08-23-52-401Z.jsonl`. Actual spend: **$0.113843**.

The harness stores every pre-gate evaluation with its Jev probabilities and citations, so thresholds
were re-scored offline from that file; no extra model calls were made for the table below.

## Dev results

Top-three exact file + line recall, 30 seeded issues. "Shown" is the number of recommendations that
cleared the gate across six runs. "Rejected hits" and "rejected non-hits" count individual
observations, not top-three slots.

| Threshold set | real | support | specific | generic ≤ | actionable | Recall | Hits | Shown | Rejected hits | Rejected non-hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ungated | 0.00 | 0.00 | 0.00 | 1.00 | 0.00 | 50.0% | 15/30 | 18 | 0 | 0 |
| current provisional | 0.55 | 0.50 | 0.50 | 0.45 | 0.50 | 46.7% | 14/30 | 18 | 28 | 4 |
| moderate | 0.80 | 0.40 | 0.60 | 0.40 | 0.50 | 50.0% | 15/30 | 18 | 26 | 5 |
| balanced | 0.75 | 0.45 | 0.60 | 0.40 | 0.50 | 50.0% | 15/30 | 18 | 28 | 4 |
| strict2 | 0.85 | 0.40 | 0.60 | 0.35 | 0.50 | **53.3%** | 16/30 | 18 | 33 | 6 |
| **strict (selected)** | **0.90** | **0.30** | **0.50** | **0.30** | **0.50** | **53.3%** | **16/30** | **17** | **38** | **9** |
| strict3 | 0.90 | 0.35 | 0.60 | 0.35 | 0.50 | 43.3% | 13/30 | 15 | 39 | 8 |

## Selection rule and result

Rule fixed before looking at the table: maximize dev top-three recall; among threshold sets within
one hit of the best, prefer the set that rejects the most non-hit observations; break any remaining
tie toward the set that shows fewer than three recommendations at least once (the abstention
behaviour under test).

Selected: **real-defect ≥ 0.90, quote-support ≥ 0.30, project-specific ≥ 0.50, generic ≤ 0.30,
actionable-soon ≥ 0.50.**

- Dev recall is 16/30 (53.3%), higher than the ungated 15/30. Filtering high-scoring non-hits
  promoted lower-ranked real hits into the top three.
- It rejects 38 individual hit observations and 9 non-hit observations. Rejecting an observation
  does not mean losing the issue: a duplicate or a related recommendation often still covers it.
- It shows fewer than three recommendations in one of six dev runs (auth-service shows two).
- The dev set is one repetition per fixture and synthetic. The held-out criterion allows C' recall
  as low as B − 5 pp; this selection is a bet that the strict real-defect bar buys abstention without
  exceeding that loss.

## Why not the moderate set

The moderate and balanced sets preserve ungated dev recall and never show fewer than three. They are
safer for recall but do not exercise the abstention hypothesis. The pre-registered question is
whether calibrated abstention can cut clean-control and decoy false positives; a gate that never
abstains cannot answer it. The strict set is the dev-supported test of that question.

## Limits

- Six dev runs, 30 seeded issues, one model. The difference between 15 and 16 hits is one hit.
- The gate thresholds are provisional heuristics, not calibrated risk.
- No held-out fixture was inspected or run for this selection. The next run is the held-out run in
  `docs/evals.md`.
