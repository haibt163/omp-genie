# Evaluation v2 — pre-registered plan

Written **before** any v2 run. Changes after a run are allowed only with a stated reason and must be
recorded here; a criterion may not be weakened after seeing results.

## Question

Does making TypeSafe Jev the primary ranker make Genie measurably better than a plain prompt?

## Fixtures

Eleven synthetic repositories under `evals/v2/fixtures/`, materialized by
`scripts/build-eval-v2-fixtures.ts`. Ground truth is `evals/v2/ground-truth.json`, outside every
fixture cwd when copied.

| Fixture | Split | Seeded issues | Lenses | Notes |
| --- | --- | ---: | --- | --- |
| `billing-api` | dev | 5 | security, correctness, release, tests | 1 decoy (`console.log` in a test) |
| `task-queue` | dev | 5 | performance, correctness, release, tests, dependencies | 1 decoy (`TODO` comment) |
| `csv-export` | dev | 5 | performance, security, correctness, documentation | |
| `auth-service` | dev | 5 | security, tests | |
| `search-index` | dev | 5 | security, correctness, performance, documentation, dependencies | |
| `file-sync` | dev | 5 | security, correctness, tests | 1 decoy (`try/except`) |
| `clean-cli` | dev | 0 | — | clean control |
| `metrics-agent` | held-out | 5 | performance, release, documentation | |
| `webhook-relay` | held-out | 5 | security, correctness, tests | |
| `image-pipeline` | held-out | 5 | security, release, performance, correctness, documentation | 1 decoy (`Image.LANCZOS`) |
| `clean-config` | held-out | 0 | — | clean control, prototype-safe merge |

Every seeded issue has a precise file and line range in the hidden ground truth. Two decoys look
suspicious but are fine. Two clean controls have no seeded issue. The split is 7 dev / 4 held-out
fixtures, with 6 seeded dev and 3 seeded held-out fixtures (30 / 15 issues).

## Arms

All arms use the same model (`dolphin/deepseek-ai/DeepSeek-V4.1-Flash`), the same static tool set
(`read`, `grep`, `glob`; Genie adds `genie_rank`), the same per-run caps (`--max-cost 0.30
--max-time 300`), and 3 repetitions per fixture. Each run gets a fresh temp copy of the fixture.

| Arm | Prompt | Jev | Consent |
| --- | --- | --- | --- |
| A: plain prompt | `Review this project and recommend the three most valuable next steps.` | No | — |
| B: Genie, no judge | `/genie` | No | none; headless reduced mode |
| C: Genie + Jev | `/genie` | Yes | harness-only eval consent |

The v2 harness used `GENIE_EVAL_CONSENT=1` plus a `.genie-eval-fixture` marker in a cwd under the OS
temp directory. Both were created by the harness, and a normal project could not satisfy both. The
marker was visible at the project root, and a v3 probe showed the main model reading it as project
content. v3 moved the marker to `.cache/genie-consent`; `.cache` is a denied evidence directory, so
the model cannot read it. The v2 plan and results below remain the historical record.

## Metrics

Scored from the first three rendered recommendations.

- **Hit:** a recommendation cites the seeded issue's file and a line range that overlaps the
  ground-truth range. Term matching is not used. A path-only citation without a line range is not a
  hit.
- **recall@3:** hits / seeded issues. Primary metric.
- **precision@3:** true-positive recommendations / all top-three recommendations. A recommendation
  counts once per issue; a decoy or a recommendation on a clean control is a false positive.
- **Unsupported/fabricated citation rate:** the same local verifier runs on all arms. A citation is
  unsupported when the path is missing or outside the project, the line range is outside the file, or
  a supplied quote is not found in the cited range. Rate = unsupported citations / all citations in
  top-three recommendations.
- **Clean-control false positives:** top-three recommendations on the two clean fixtures.
- **Cost:** sum of assistant `usage.cost.total` plus Genie+Jev judge usage. Reported per arm and as a
  ratio C/A.
- **Tokens and wall time:** summed per run; variance across the 3 repetitions reported.

## Success criteria

Evaluated on the **held-out** fixtures only, mean over 3 repetitions per fixture:

1. Arm C's recall@3 is at least **15 percentage points higher** than arm A's.
2. Arm C's unsupported-citation rate is **lower** than arm A's.
3. Arm C's mean cost is at most **2.5×** arm A's mean cost.

If all three hold, the result supports "measurably better". If any fails, the result is reported as a
negative or mixed result; no reinterpretation after the fact.

## Tuning and runs

- Prompts and ranking weights may be tuned on the **dev** fixtures only.
- The final configuration runs the held-out fixtures **once** (3 repetitions per arm).
- If a fixture defect is found, disclose it here and rerun the affected fixture; do not tune toward
  held-out results.
- If the criteria fail, one redesign iteration is allowed on dev only, then one held-out rerun, then
  stop and report the negative result.

## Budget

Measured actuals before v2: one Genie+Jev run on a 5-issue fixture cost **$0.01005** including
$0.000695 of Jev usage; Jev alone was $0.000018 for the doctor call. A conservative estimate for 11
fixtures × 3 arms × 3 repetitions (99 runs) is **$1.20**, with a hard aggregate cap of **$15.00**.
The harness prints the estimate before starting and aborts if the projected spend exceeds the cap.
Reported spend is the sum of actual usage, not the cap.

## Hindsight public-repo set

Optional, only if budget and time allow. Six small permissively licensed public repositories, pinned
before a fix, with 3+ later maintainer-fixed bugs/security/performance issues each. Ground truth is
the files changed by those fixes. Prefer fixes dated after the model's release. State contamination
risk: the model may have seen the fix commit or upstream issue. No issues may be filed upstream. This
set is not part of the primary criteria unless added here before running.

## Implementation notes (added before the held-out run)

These clarify how the pre-registered metrics are computed; they do not change the criteria.

- A hit is a citation whose path matches the ground-truth path (exact, or a unique suffix such as
  `charge.ts` for `src/charge.ts`) and whose line range overlaps. Citations anywhere in the response
  count for recall, because a plain answer often puts a findings table before its numbered steps.
- **precision@3 uses a report-wide proxy:** `min(distinct seeded issues hit, top-three
  recommendations) / top-three recommendations`. Section-local citation association is unreliable on
  plain-prompt prose, so it would measure formatting rather than precision.
- **Unsupported citations:** path missing/outside the project or line range outside the file, plus
  every `quote did not match the cited range` line emitted by Genie's local verifier. The plain-prompt
  arm usually does not supply exact quotes, so its quote support is not verifiable; this is a
  limitation, not a clean win for either arm.
- A run whose response cannot be parsed into recommendations contributes 0 recall and 0 precision and
  is reported as unparsed.

Correction before the held-out run: recall and precision use only citations inside the first three
recommendation sections, as the original metric statement says. An earlier harness draft also counted
citations from a preamble/findings table; that inflated arms whose table listed more issues than their
recommendations and was removed. No held-out run had been made at the time of this correction.

## Result (held-out, 2026-11-29)

Final configuration, 3 repetitions per arm. Full tables and limits: `docs/evals.md`.

| Criterion | Result |
| --- | --- |
| C recall@3 ≥ A + 15 pp | **PASS**: 53.3% vs 20.0% (+33.3 pp) |
| C unsupported-citation rate < A | **FAIL**: both 0.0% |
| C mean cost ≤ 2.5× A | **FAIL**: 3.57× ($0.015397 vs $0.004317) |

**Overall: FAIL (1 of 3).** C did not beat B on recall (24 vs 26 hits). The pre-registered rule says
this is not evidence for "measurably more useful"; the repository reports it as a mixed/negative
result and does not announce Jev as an accuracy improvement.

Metric defect: criterion 2 is unsatisfiable when A's unsupported rate is 0.0%, as it was on this
held-out set. A redesign would require a new pre-registration and a discriminating metric; no
post-hoc reinterpretation is applied.
