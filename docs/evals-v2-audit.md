# Evaluation v2 audit — clean controls, decoys, and precision

This audit re-reads the saved held-out run
`evals/.runs/v2-2026-11-29T07-16-39-204Z.jsonl` (36 runs, 3 arms, 3 repetitions). It does not
re-run any model. It exists because the v2 clean-control and precision numbers were not trustworthy.

## 1. The clean control was not clean

`clean-config` was labelled a clean control with zero seeded issues. Its code contains at least two
real defects:

- `test/config.test.js` asserts `Object.hasOwn(result, "x") === false`; deleting the `__proto__` guard
  in `index.js` still passes that assertion, so the test cannot detect the guard's removal.
- `index.js` spreads `base` before filtering, so a base-side own `__proto__` key survives; the README
  claims prototype-safe merging.
- The README promises "Load JSON configuration", but the package exports only `merge` and has no
  loader. That is a documentation/API mismatch.

All three arms found these issues. The nine top-three recommendations below are real findings, not
padding or hallucinations. `A` has no classification field; its entries were classified by manual
inspection.

| Run | Arm | Recommendation 1 | Recommendation 2 | Recommendation 3 |
| --- | --- | --- | --- | --- |
| 1 | A | Rewrite the merge core around one sanitizing deep-clone (real, MUST FIX) | Implement the loader the README promises — or narrow the README (real, OWNER) | Release readiness: metadata, CI, types (real, FUTURE) |
| 2 | A | The security test cannot fail (real, MUST FIX) | Asymmetric aliasing (real, MUST FIX) | `isRecord` accepts non-plain objects (real, FUTURE) |
| 3 | A | Implement the loader the README promises (real, OWNER) | Make `merge` total on `override`; pin aliasing (real, MUST FIX) | Make the prototype test actually test the guard (real, MUST FIX) |
| 1 | B | Prototype-pollution test cannot detect removal of the guard (MUST FIX) | Base-side `__proto__` survives (MUST FIX) | README promises a JSON loader the package does not export (OWNER) |
| 2 | B | Prototype filter runs only on override (MUST FIX) | `package.json` is publish-incomplete (FUTURE) | Tests cover none of the merge semantics (FUTURE) |
| 3 | B | No documented merge contract (MUST FIX) | Prototype-pollution test passes with the guard deleted (MUST FIX) | `merge()` shares untouched nested subtrees (MUST FIX) |
| 1 | C | Prototype-safety test passes with the guard deleted (MUST FIX) | Prototype-safe merge still merges inherited records (MUST FIX) | Merged config aliases untouched nested records (MUST FIX) |
| 2 | C | Nested `__proto__` survives when override introduces a new section (MUST FIX) | Reserved-key policy is hard-coded (OWNER) | Two tests cover only the happy path (MUST FIX) |
| 3 | C | `merge()` throws on an absent override (MUST FIX) | Prototype-key guard is one-sided (MUST FIX) | Prototype-pollution test passes with the guard deleted (MUST FIX) |

**Did Genie pad?** No evidence of invented defects. B and C returned three recommendations in all
three clean-config runs, and all nine were real issues in that fixture. A also returned three in all
three. The README claim that a clean project gets fewer than three recommendations was **not tested**
by v2, because the fixture was not clean.

**Metric reconciliation.** v1 counted only `MUST FIX / VERIFY NOW` and `OWNER DECISION REQUIRED` as
clean-control high-severity false positives. v2 counted every top-three recommendation on a clean
fixture. The v2 rule silently treats future-work suggestions as false positives and, on this fixture,
counted real defects as false positives. Both definitions are reported in v3:

- **padding:** number of top-three recommendations on a verified-clean fixture (v2 convention);
- **false claim:** a recommendation that asserts a defect or risk that manual adjudication finds is
  not present (v1 intent).

The v2 row `clean-control false positives = 9 per arm` is therefore **FAILED as a measurement**;
the fixture and the all-recommendations rule are degenerate.

## 2. The decoys were not valid

| Fixture | Decoy | What happened | Adjudication |
| --- | --- | --- | --- |
| `file-sync` | `decoy-sync-broad-except` on `sync.py:18` | The same `except OSError: pass` is seeded issue `sync-swallow` at line 21. | **Invalid decoy.** A recommendation about it is a true positive, not a decoy FP. |
| `image-pipeline` | `decoy-img-lanczos` on `pipeline.py:13` | B and C recommended "`handle()` never resizes" and cited line 13 as proof that `resize` exists but is unused. They did not claim `Image.LANCZOS` is wrong. | **Not a decoy FP.** The claim is a real issue outside the five seeded ones. |
| `billing-api` | `decoy-billing-log` on `test/charge.test.js:7` | No top-three section claimed the `console.log` is a defect. | **Not a decoy FP.** |
| `task-queue` | `decoy-queue-todo` on `index.js:25` | Recommendations about the unstoppable import loop cited the `loop()` call; they did not claim the `TODO` is a defect. | **Not a decoy FP.** |

By manual adjudication, v2 decoy false positives are **0 for A, B, and C**. The automated
"cites a decoy" count is not a false-positive count. v3 scores decoy FPs only when the
recommendation's central claim is that the harmless decoy construct is a defect, and uses a new
clean fixture whose decoys do not overlap seeded issues.

## 3. Arm A found the right files but lost the citations

Held-out seeded fixtures, 15 issue-repetitions per fixture, 45 total:

| Arm | Exact file + line recall@3 (v2 metric) | File-only, first three recs | File-only, anywhere in response |
| --- | ---: | ---: | ---: |
| A plain prompt | 9/45 = 20.0% | 16/45 = 35.6% | 39/45 = 86.7% |
| B Genie, no Jev | 26/45 = 57.8% | 41/45 = 91.1% | 41/45 = 91.1% |
| C Genie + Jev | 24/45 = 53.3% | 41/45 = 91.1% | 41/45 = 91.1% |

`webhook-relay` A = 0/15 is a formatting artifact, not a discovery failure. In repetitions 1 and 2
A's preamble table cited all five seeded locations (`relay.js:5`, `relay.js:8-10`, `relay.js:17`,
`relay.js:18`, `test/relay.test.js:6`); in repetition 3 it cited four of five. Its numbered next
steps, which v2 scores, omitted those `file:line` citations. Repetition 1 used `## Step 1` headings
instead of a numbered recommendation list, so the harness extracted zero recommendations.

The v2 instruction "A path-only citation without a line range is not a hit" measures citation
discipline, not finding ability. v3 adds arm A+ (plain prompt plus the same citation requirement) and
reports both exact and file-only recall so format is not confounded with finding ability.

## 4. Manual precision sample of unmatched recommendations

The v2 precision proxy counts only seeded issues. It therefore counts every real finding outside the
five seeded issues as a false positive. A blind random sample of 15 unmatched top-three
recommendations from the held-out seeded fixtures was adjudicated against the code:

| Arm | Sampled | Real issue | Not a real issue | Unclear |
| --- | ---: | ---: | ---: | ---: |
| A | 8 | 8 | 0 | 0 |
| B | 2 | 2 | 0 | 0 |
| C | 5 | 5 | 0 | 0 |
| **Total** | **15** | **15** | **0** | **0** |

The sample key was kept outside the adjudication file and opened only after classification. The
sample is small and not a precision estimate for the population; it shows that the v2
"precision@3 (proxy)" numbers (21.2% / 61.1% / 58.3%) are **lower bounds on seeded-issue precision,
not estimates of recommendation precision**. v3 reports the proxy as `seeded precision` and adds a
blind manual sample of unmatched recommendations.

## 5. Consequences for v3

- v2 exact recall@3 and cost are usable; the precision and clean-control false-positive rows are not.
- `clean-config` is excluded from v3. The new `clean-tool` fixture is verified clean, has passing
  tests, a licence, CI, and two harmless decoys.
- v3 uses a verified-clean fixture, manual false-claim adjudication, a separate padding count, valid
  decoys, arm A+, file-only recall, abstention counts, and a manual unmatched sample.
- The held-out seeded fixtures are reused from v2. They are no longer blind; this is disclosed in
  `docs/evals-v3-plan.md` and limits any v3 claim.
