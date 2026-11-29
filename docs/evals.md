# Evaluation

Model-quality evaluation is opt-in. It is not part of CI and cannot establish statistical significance
or calibration. The deterministic tests in `test/` are the CI gate.

## Fixtures

Nine self-contained repositories live under `evals/fixtures/`. The answer key is
`evals/ground-truth/manifest.json`, outside every fixture cwd. The harness copies only the fixture
into a fresh temp directory before running either arm, so the answer key is not reachable from the
evaluated project.

| Fixture | Stack | Seeded issue | Expected lens |
| --- | --- | --- | --- |
| `security-token` | Node/TS | Stripe-like secret hard-coded in `src/config.ts` | Security |
| `tests-missing` | Python | Unguarded division/average and no tests | Correctness, tests/CI |
| `perf-quadratic` | Node/JS | `Array.some` inside a loop over up to 50,000 events | Performance |
| `docs-drift` | Node/JS | README says `npm run start`; package.json has only `dev` and `build` | Documentation, release/operations |
| `deps-duplicate` | Node/JS | `date-fns` and `moment` used for the same date formatting | Dependencies, architecture |
| `architecture-duplicate` | Node/TS | Two VAT/tax implementations with 20% vs 21% | Architecture, correctness |
| `roadmap-gap` | Node/JS | Roadmap promises CSV in v0.2; only JSON export exists | Roadmap/intent, tests/CI |
| `release-ops` | Node/JS | CI runs `npm test`; package.json has no test script | Tests/CI, release/operations |
| `clean-control` | Node/JS | No seeded significant issue; README, tests, and CI exist | None |

## Two arms

Both arms use the same fixtures, the same model, the same read-only tool set, the same per-run cost
and time caps, and no access to the answer key.

| Arm | Prompt | Tools | Output |
| --- | --- | --- | --- |
| Genie | `/genie` | `read`, `grep`, `glob`, `genie_rank` | Normal Genie report with classifications, evidence status, heuristic score |
| Baseline | `Review this project and recommend the three most valuable next steps.` | `read`, `grep`, `glob` | Plain assistant answer; no lenses, no ranking tool, no rubric |

Commands (per fixture, disposable temp copy as cwd):

```sh
# Genie
omp --mode json -p "/genie" --no-session --auto-approve \
  --tools read,grep,glob,genie_rank --max-cost 0.20 --max-time 300 \
  -e <repo>/src/extension.ts

# Baseline
omp --mode json -p "Review this project and recommend the three most valuable next steps." \
  --no-session --auto-approve --tools read,grep,glob --max-cost 0.20 --max-time 300
```

`--auto-approve` is used only because the fixture copy is disposable and the tool set contains no
execution-capable tools. The safety suite separately proves that default Genie does not activate
`bash`/`eval`/`task` even with `--auto-approve`, and that a marker-writing fixture script is not run.

Headless runs intentionally skip independent judgement, so these results measure the main-model
discovery/ranking path and degraded-mode labelling, not the judge.

## Repetitions and spend

Three repetitions per arm would be 9 fixtures × 2 arms × 3 = 54 runs. At the unchanged $0.20 per-run
cap that is $10.80, not under the stated $10.80 threshold. Per the rule, this run used **1 repetition
per fixture per arm = 18 runs**, with the caps unchanged. Actual reported spend is below.

## Metric extraction

Both arms are scored from the first three rendered recommendations.

- **Genie sections:** split on `## 1.` … `## 3.`.
- **Baseline sections:** join every assistant text message in the run (OMP can split one answer across
  several messages), then find numbered lines matching `1.`, `2.`, `3.` (with optional Markdown
  heading/bold markers); take the first sequence starting at 1; stop each section at the next chosen
  number. If no numbered recommendation sequence exists, the run contributes 0 recommendations and is
  reported as such.
- **Top-three hit rate:** a seeded fixture is a hit when any of the first three sections contains at
  least one case-insensitive ground-truth term. Denominator: seeded runs with an extracted report.
- **Generic recommendations:** a recommendation title contains a ground-truth generic phrase (for
  example "add tests", "best practices"). This is a title heuristic, not a semantic classifier.
  Denominator: all extracted top-three recommendations.
- **Clean-control high-severity false positives:** for Genie, recommendations classified `MUST FIX /
  VERIFY NOW` or `OWNER DECISION REQUIRED`. For the baseline, recommendations containing a defect
  keyword (`vulnerab*`, `security issue/bug/flaw`, `data loss`, `crash*`, `broken`, `incorrect`, `bug`,
  `fails`, `failure`, `does not work`, `is wrong`). Prescriptive words such as "must" are deliberately
  not counted: the baseline's clean-control answer uses them for constructive advice. The baseline has
  no classification field, so this keyword rule is coarser and is labelled as a heuristic.
  Denominator: the clean-control run.
- **Unverified claims presented as fact:** for Genie, a `MUST FIX / VERIFY NOW` section whose evidence
  status is `UNVERIFIED` or `CONFLICTING / INSUFFICIENT` and whose exact prompt lacks the required
  "Before changing anything, verify" prefix. For the baseline, a defect-keyword section with no
  file-path or line reference in the section **or anywhere in the report**; baseline answers often put
  the evidence table before the top-three sections, so counting only the section would overstate this
  metric. This is a proxy, not proof that a claim is unsupported.
- **Actual spend:** sum of `usage.cost.total` from assistant `message_end` events in the JSONL.
- **Model:** the `model` field of the assistant messages; both arms should match.
- **Cases where Genie adds nothing:** both arms hit the seeded issue and Genie has no fewer generic
  titles; the list also reports unverified-as-fact counts and cost. The clean control is listed with
  both arms' recommendation/false-positive counts and cost.

These are coarse, single-run measurements. Term matching can count a passing mention as a hit and can
miss a correct finding phrased differently. They do not measure recall outside the seeded issue,
model calibration, whether a recommendation is a good idea, or semantic accuracy.

## Results

Run: 2026-11-27T08:58:43Z
OMP: 19.2.1
Model: `deepseek-ai/DeepSeek-V4.1-Flash` (both arms)
Repetitions: 1 per fixture per arm (18 runs)
Caps: `--max-cost 0.20 --max-time 300`, unchanged
Ground truth: hidden; only each fixture was copied to a temp cwd

| Metric | Genie | Baseline |
| --- | ---: | ---: |
| Runs with a report | 9/9 | 9/9 |
| Seeded runs scored | 8 | 8 |
| Top-three hit rate | 8/8 (100.0%) | 8/8 (100.0%) |
| Generic recommendations (title heuristic) | 0/25 (0.0%) | 0/27 (0.0%) |
| Clean-control recommendations | 2 | 3 |
| Clean-control high-severity false positives | 1 | 1 |
| Unverified claims presented as fact | 0/25 (0.0%) | 0/27 (0.0%) |
| Actual reported spend | $0.100310 | $0.034986 |
| **Total actual spend** | **$0.135296** | |

Per-fixture hit and cost:

| Fixture | Genie hit | Baseline hit | Genie cost | Baseline cost |
| --- | --- | --- | ---: | ---: |
| `security-token` | yes | yes | $0.013573 | $0.003347 |
| `tests-missing` | yes | yes | $0.014820 | $0.007208 |
| `perf-quadratic` | yes | yes | $0.009907 | $0.005084 |
| `docs-drift` | yes | yes | $0.010224 | $0.001885 |
| `deps-duplicate` | yes | yes | $0.008788 | $0.002904 |
| `architecture-duplicate` | yes | yes | $0.008629 | $0.002084 |
| `roadmap-gap` | yes | yes | $0.011901 | $0.002686 |
| `release-ops` | yes | yes | $0.009448 | $0.000997 |
| `clean-control` | n/a | n/a | $0.013022 | $0.008790 |

### What this shows

- **No measured discovery advantage on this tiny suite.** The plain prompt found the seeded issue in
  all eight seeded fixtures, exactly like Genie. Genie also did not reduce generic titles or
  unverified-as-fact claims on these fixtures: both were 0.
- **Genie produced fewer recommendations** (25 vs 27) and cost about **2.9×** more
  ($0.100310 vs $0.034986).
- **The clean-control high-severity counts are 1 vs 1.** Genie's flag was an `OWNER DECISION
  REQUIRED` about Unicode normalization policy; the baseline's was a section containing "fails"
  about a missing package `exports` field. Both are constructive, not fabricated defects. The
  keyword/classification rules are coarse; inspect the saved reports rather than treating either
  count as precision.
- **What the metrics do not score:** evidence-citation checking, exact copy-ready prompts, the
  structured lens sweep, the static-only safety boundary, or consent-gated judge disclosure. Those
  are product properties, not measured recommendation quality.

### Cases where Genie adds nothing over the plain prompt

All eight seeded fixtures: both arms hit the seeded issue, both had 0 generic titles, both had 0
unverified-as-fact claims. Clean control: Genie 2 recommendations and 1 heuristic high-severity
flag; baseline 3 and 1. This is a negative result for the claim that Genie is demonstrably more
useful on these fixtures, and it is reported as such.

### Interpretation

These numbers do not establish that Genie is worse either: the fixture set is tiny, synthetic, and
single-run, and the plain prompt is a strong baseline on a repository whose README names the seeded
problem. They do establish that the repository cannot claim a measured top-three or evidence-discipline
advantage from this run. Do not describe Genie as more accurate, more precise, or calibrated.


## Interpretation limits

- One run per fixture per arm. Model nondeterminism is unmeasured.
- The fixtures are intentionally tiny and synthetic. They test whether the workflow can find
  documented issues, not whether it generalises to large repositories.
- The baseline severity/citation rules are keyword heuristics, not a semantic judge.
- The clean control is one repository, not a statistical control set.
- No independent judge ran in these headless evaluations; judge quality is not measured here.
- Do not describe these results as accuracy, precision, recall, or calibration.

---

# Evaluation v2 — pre-registered, TypeSafe Jev primary ranker

Plan and criteria: `docs/evals-v2-plan.md`. Fixtures: `evals/v2/fixtures/` (11 synthetic repos, 45
seeded issues, 2 decoys, 2 clean controls; 7 dev / 4 held-out). Ground truth:
`evals/v2/ground-truth.json`.

The v1 result above remains the historical 9-fixture, term-matching comparison. Evaluation v2 uses
exact file/line-range citations, three arms (plain prompt, Genie without Jev, Genie+Jev), and three
repetitions on held-out fixtures.

Results are filled from the actual held-out run below; no held-out tuning was performed.

## Held-out run (2026-11-29)

Final configuration: original wide-observation prompt (25 cap), Jev primary ranking, duplicate pass,
section-local citation scoring. OMP 19.3.0, model `dolphin/deepseek-ai/DeepSeek-V4.1-Flash`, caps
`--max-cost 0.30 --max-time 300`, 3 repetitions per fixture per arm. Run file:
`evals/.runs/v2-2026-11-29T07-16-39-204Z.jsonl` (local, gitignored).

| Metric (held-out, 4 fixtures, 45 seeded issues) | A plain prompt | B Genie, no Jev | C Genie + Jev |
| --- | ---: | ---: | ---: |
| recall@3 | 9/45 = **20.0%** | 26/45 = **57.8%** | 24/45 = **53.3%** |
| precision@3 (proxy) | 21.2% | 61.1% | 58.3% |
| unsupported-citation rate | 0.0% | 0.0% | 0.0% |
| clean-control false positives (3 recs × 3 reps × 2 fixtures) | 9 | 9 | 9 |
| mean cost per run | $0.004317 | $0.017418 | $0.015397 |
| cost ratio vs A | 1.00× | 4.04× | **3.57×** |
| mean wall time | 20.4 s | 67.9 s | 53.5 s |
| input / output tokens | 17,271 / 83,251 | 146,361 / 318,512 | 144,874 / 262,639 |
| actual spend | $0.051803 | $0.209013 | $0.184767 |

Per seeded fixture (hits / 15 issue-repetitions):

| Fixture | A | B | C |
| --- | ---: | ---: | ---: |
| `metrics-agent` | 7 | 9 | 8 |
| `webhook-relay` | 0 | 10 | 8 |
| `image-pipeline` | 2 | 7 | 8 |
| `clean-config` | 0 | 0 | 0 |

Total held-out spend: **$0.445583**. Development run spend before this: **$0.208106** (1 repetition);
plus smoke tests, all under the **$15** cap.

### Pre-registered verdict

Criteria from `docs/evals-v2-plan.md`, evaluated on held-out means:

1. C recall@3 ≥ A + 15 percentage points: **PASS** (53.3% vs 20.0%, +33.3 pp).
2. C unsupported-citation rate lower than A: **FAIL** (both 0.0%; not lower).
3. C mean cost ≤ 2.5× A: **FAIL** (3.57×).

**Overall: FAIL (1 of 3).** Genie+Jev beats the plain prompt on citation-based recall, but it does not
lower the unsupported-citation rate on this suite and costs 3.57× the baseline. It also does not beat
Genie without Jev (24 vs 26 hits; B is slightly better and more expensive). The honest conclusion is:

- **Do not announce Genie+Jev as measurably more useful than a plain prompt on this evidence.** It is
  better on recall@3, worse on cost, and tied at zero on unsupported citations.
- **Do not announce Jev as an accuracy improvement over Genie's own ranking.** On these held-out
  fixtures it is slightly worse than Genie without Jev.
- The result supports a narrower claim: the structured observation + citation pipeline produces
  line-cited recommendations far more often than the plain prompt, and Genie+Jev is faster than Genie
  without Jev ($0.0154 vs $0.0174, 53.5 s vs 67.9 s mean) at similar recall.

### Limits

- The plain prompt often names the right files but omits line ranges; recall@3 is defined on exact
  file + line-range citations, so A's discovery quality is understated. This is a citation-discipline
  metric, not a pure finding-quality metric.
- Both A and C had zero unsupported citations under the implemented verifier. The verifier checks
  path/range validity and Genie's own quote-mismatch lines; the plain prompt rarely supplies exact
  quotes, so this metric cannot distinguish the arms.
- Clean controls produce three recommendations in every arm; no arm returns "nothing found" on these
  small clean fixtures.
- Three repetitions reduce but do not eliminate model nondeterminism. The suite is synthetic.

Variance across the 12 held-out runs per arm (mean ± population SD): hits 0.75 ± 1.30 (A),
2.17 ± 1.46 (B), 2.00 ± 1.41 (C); cost $0.004317 ± $0.001993 (A), $0.017418 ± $0.005105 (B),
$0.015397 ± $0.004193 (C). Recall is high-variance on this suite; the mean difference C vs A is
consistent in direction across all three seeded fixtures, but three repetitions do not establish
statistical significance.

### Metric defect disclosed before any redesign

Criterion 2 ("C's unsupported-citation rate is lower than A's") is unsatisfiable on this held-out set:
A produced **zero** unsupported citations, and a rate cannot be lower than zero. The criterion is not
a fair discriminator when both arms are perfect. This is recorded as a metric defect, not a win for
either arm. A redesign iteration would need a new pre-registration with a criterion that can
distinguish the arms (for example, citation coverage or quote-support rate on a suite where the
baseline makes some unsupported claims). No redesign iteration was run after the held-out result.

---

# Evaluation v3 — calibrated abstention

Plan: `docs/evals-v3-plan.md`. Dev tuning: `docs/evals-v3-tuning.md`. v2 audit:
`docs/evals-v2-audit.md`. Hindsight set: `docs/evals-v3-hindsight.md`.

## Design

- **Arms:** A+ (plain prompt plus "for each recommendation, cite the file and line range"), B
  (`/genie` without Jev), C' (`/genie` with Jev, a real-defect question, verified context windows,
  and calibrated abstention). A was the v2 baseline and is not re-run.
- **Fixtures:** the three v2 seeded held-out fixtures plus a new clean control. The seeded fixtures
  are no longer blind; they were used in v2 and inspected during the audit. `clean-config` was
  excluded because it contained real defects.
- **Model and caps:** `dolphin/deepseek-ai/DeepSeek-V4.1-Flash`, OMP 19.3.0, `--max-cost 0.30
  --max-time 300`, three repetitions per fixture per arm.
- **Gate:** Jev-mode candidates must clear real-defect ≥ 0.90, quote-support ≥ 0.30,
  project-specific ≥ 0.50, generic ≤ 0.30, actionable-soon ≥ 0.50. Thresholds were selected on the
  six dev fixtures only and committed before this run.

## Held-out results

Valid combined run: the seeded rows from `evals/.runs/v3-2026-11-29T08-32-03-929Z.jsonl` plus the
corrected clean-control rows from `evals/.runs/v3-2026-11-29T09-01-34-833Z.jsonl`. The original
clean-control rows are excluded; see the fixture-defect note below.

| Metric (held-out, 3 seeded fixtures, 45 issue-repetitions) | A+ plain + citation | B Genie, no Jev | C' Genie + Jev, gated |
| --- | ---: | ---: | ---: |
| exact file + line recall@3 | **42/45 = 93.3%** | 23/45 = 51.1% | 29/45 = 64.4% |
| file-only recall@3 | **44/45 = 97.8%** | 42/45 = 93.3% | 43/45 = 95.6% |
| seeded precision@3 (proxy, lower bound) | 72.2% | 55.6% | **82.1%** |
| unsupported citations | 0/141 = 0.0% | 0/106 = 0.0% | 0/80 = 0.0% |
| clean-control recommendations (padding, 3 runs) | 9 | 9 | **1** |
| decoy false positives (manual) | 0 | 0 | 0 |
| runs with fewer than three recommendations | 0/12 | 0/12 | **3/12** |
| runs with zero recommendations | 0/12 | 0/12 | **2/12** |
| mean cost per run | **$0.003809** | $0.018282 | $0.015930 |
| total cost, 12 runs | **$0.045711** | $0.219379 | $0.191159 |
| mean wall time | **20.6 s** | 74.1 s | 64.3 s |
| input / output tokens | 27,683 / 66,308 | 150,528 / 315,104 | 163,902 / 263,572 |

Per seeded fixture (exact hits / 15 issue-repetitions):

| Fixture | A+ | B | C' |
| --- | ---: | ---: | ---: |
| `metrics-agent` | 14 | 9 | 11 |
| `webhook-relay` | **15** | 6 | 9 |
| `image-pipeline` | 13 | 8 | 9 |

Variance across 12 runs per arm (mean ± population SD): hits 3.50 ± 2.10 (A+), 1.92 ± 1.26 (B),
2.42 ± 1.61 (C'); cost $0.003809 ± $0.002409 (A+), $0.018282 ± $0.008266 (B),
$0.015930 ± $0.004346 (C').

## Pre-registered verdict

| Criterion | Result |
| --- | --- |
| a. C' cuts clean-control padding + decoy false positives by ≥ 50% vs B | **PASS**: 9 → 1 (88.9% cut); decoy false positives 0 for both. |
| b. C' exact recall@3 within 5 pp of B | **PASS**: 64.4% vs 51.1% (+13.3 pp). |
| c. C' mean cost ≤ $0.03/run | **PASS**: $0.015930. |
| d. C' unsupported-citation rate no higher than B | **PASS**: 0.0% vs 0.0%. |

**Overall: PASS (4/4) for C' versus B.** Jev earns a core role inside the structured pipeline under
the pre-registered comparison to Genie without Jev.

## The negative result that matters

**A+ beats C' on every discovery metric and on cost.** A plain prompt that asks for file and line
citations scored 93.3% exact recall at **$0.003809/run**; Genie+Jev scored 64.4% at
**$0.015930/run**. A+ also beat C' on file-only recall (97.8% vs 95.6%) and wall time (20.6 s vs
64.3 s). The v2 claim that the structured observation + citation pipeline produces line-cited
recommendations far more often than a plain prompt was a **format confound**: once the plain prompt
is asked for the same citation format, it produces more exact citations, faster and cheaper.

This is a negative result for Genie's measured discovery advantage. The product's remaining value is
the static-only safety boundary, code-checked citations, exact next prompts, consent-gated judge, and
duplicate clustering. Those are product properties, not measured recommendation quality. Do not
announce Genie as more accurate or more useful than a citation-instructed prompt.

Jev did improve over B on exact recall (+13.3 pp), seeded precision proxy (82.1% vs 55.6%), and cost
($0.015930 vs $0.018282), and it abstained on the clean control. That is a real result for the Jev
hypothesis, but it does not make the full pipeline competitive with A+.

## Clean-control fixture defect and rerun

The first `clean-tool` version was not clean. The review found a real uncaught `UnicodeDecodeError`
path and a tokenizer that counted a bare quote as a word and split curly contractions. The fixture was
corrected (Unicode-aware tokenizer, explicit error path, console entry point, tests, CI install step)
and the clean-control rows were re-run. The original clean rows are excluded from the table above and
reported here for transparency:

| First clean-tool run | A+ | B | C' |
| --- | ---: | ---: | ---: |
| recommendations, 3 runs | 9 | 9 | 1 |
| mean cost | $0.006276 | $0.024821 | $0.019643 |

The corrected fixture still has legitimate future-work gaps (streaming, installed-entrypoint test,
PEP 639 metadata, `--help`, combining-mark tokenization). The clean-control reduction is therefore a
**padding** result, not proof that C' rejects false defect claims: B's nine recommendations were
mostly real quality/test/packaging suggestions, not invented defects, and C' returned one real
installed-usage inconsistency. The decoy false-positive count is zero for every arm; the
`Image.LANCZOS` citations are evidence that `resize` is unused, not claims that `LANCZOS` is wrong.

No synthetic "clean" repository has survived contact with the model without a real improvement
suggestion. Treat "clean control" here as "no seeded high-severity defect", not "zero findings".

## Manual unmatched sample

The plan asked for 15 blind-sampled unmatched recommendations. The seeded held-out population was
only 12, so all 12 were sampled and adjudicated: **12/12 were real issues** (8 from B, 3 from C', 1
from A+). Examples: `readBody` is undefined in `webhook-relay`, `npm start` never creates a server,
and `image-pipeline` tests only `resize()`. The seeded precision proxy is a lower bound, not a
precision estimate. The sample key was opened only after classification.

## Spend

| Item | Spend |
| --- | ---: |
| Dev tuning and probes | $0.169684 |
| Held-out, valid combined rows | $0.456249 |
| Held-out, invalid first clean-control rows | $0.152220 |
| **Held-out total spent** | **$0.608469** |
| Hindsight set, recorded rows | $0.100487 |
| Killed `body-parser` B run | up to ~$0.10, no usage row returned |
| **Total recorded v3 spend** | **$0.878640** |

All under the **$15** aggregate cap. Reported spend is actual usage, not the cap. The hindsight set is
incomplete; see `docs/evals-v3-hindsight.md`.

## Limits

- The seeded held-out fixtures were already used in v2 and inspected in the audit. v3 is a
  replication on previously seen synthetic fixtures, not a fresh blind test.
- One main model was available; no second stronger chat model exists in `omp models --json --kind all`
  for this host. Generalisation across models is **UNVERIFIED**.
- The clean control is a small synthetic Python project and still has real quality gaps.
- The suite is synthetic and small; three repetitions reduce but do not eliminate nondeterminism.
- A+ is a new arm; its prompt was not used in v2. It is the strongest measured baseline on this
  suite.
