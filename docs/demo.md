# Genie demo: default `/genie` on haibt163/ciao-vietnam

- Recorded: 2026-12-18
- Repository: <https://github.com/haibt163/ciao-vietnam>
- Commit: `f0c3ca0a18e3f047a3efa19cfbc79b234ddbfe59`
- Licence: none declared at the pinned commit (public repository)
- Genie revision: `origin/main` `cc0d40d2e1e0c440769b9177f0cbe92afa77c13b` (`Harden Genie tool restoration and strict ranking validation (#8)`)
- Host: OMP 19.4.3 on Windows
- Main model: `dolphin/deepseek-ai/DeepSeek-V4.1-Flash`
- Mode: default `/genie` (static-only; `read`, `grep`, `glob`)
- Thinking: requested `--thinking low`; the isolated session file recorded `thinkingLevel: "low"`
- Actual `tool_execution_start` events: `read` 49, `grep` 23, `glob` 5; no `bash`, `eval`, or `task` call
- Completion: 74.5 s wall time, exit 0
- Usage: 13 assistant turns; 636,670 total tokens (59,460 input, 12,346 output, 564,864 cache-read; 7,137 reasoning tokens); OMP-reported cost **$0.016144**
- Caps: no `--max-cost`; `--max-time 300` was a safety ceiling and was not reached
- Citation verification: all 27 cited path/line ranges checked against the pinned checkout; all supported their claims

Command, with the pinned clone as cwd:

```sh
omp --mode json -p "/genie" --auto-approve --max-time 300 \
  --session-dir <isolated-dir> \
  --model dolphin/deepseek-ai/DeepSeek-V4.1-Flash --thinking low \
  --no-title --no-skills --no-lsp --no-extensions --offline \
  -e <repo>/src/extension.ts
```

The `--session-dir` was an isolated directory used to record the effective thinking level. The
target checkout remained clean and unmodified.

The report below is the final assistant message, verbatim.

---

**Access:** Local filesystem reads/search only (`read`, `grep`, `glob`); no shell, Git/GitHub, or network execution. Branch, PR, CI, and deployment state were not independently verified; evidence below is repository files only. Read-only review; no checks run.

## 1. Enforce the existing checks on every PR and remove obsolete photo workflows

**Why:** The repository has the right local verification commands, but no pull-request workflow appears to run them. The only workflows target old branches and invoke scripts documented as removed. Branch protection is also absent, so the governance rule is unenforced.

**Evidence:**
- Canonical checks are defined in `package.json:8-16`.
- `.github/workflows/photo-refresh.yml:1-6,23-25` and `.github/workflows/revamp-photo-builder.yml:1-6,27` are push-only to old branches and call `scripts/revamp-images.mjs` and `scripts/photo-review-sheets.mjs`; `docs/photo-selection.md:216-217` says those scripts were removed.
- `docs/HANDOVER.md:10,29,89-90` records that branch protection/rulesets are absent.
- Validator gap: `scripts/check-images.mjs:50-66,83` checks only `640` and `960` widths, while `content/images.json:50-52` uses `1280` assets; required metadata such as credit/license/source/alt is not validated there.

**Next step:** Add a `pull_request` workflow running `npm ci`, `validate:content`, `validate:images`, `typecheck`, `lint`, and `build`; fail if `prebuild` changes tracked `content/search.json`; delete or disable the obsolete workflows; extend `check-images` to validate every `srcSet` width and required provenance fields. Then ask the Owner to add a ruleset requiring the check and PR approval.

**Verification:** A throwaway PR that removes a `1280` file or clears a credit field should fail CI before merge.

## 2. Correct stale public credits copy and finish the Vietnamese review

**Why:** The public credits page still states that dish illustrations remain, while the project documentation says they were all retired. The Vietnamese review artifact also contradicts current UI copy, and a native review remains open. This is directly on the project’s provenance and bilingual trust boundary.

**Evidence:**
- `content/ui.json:73-75` says remaining dish illustrations are original artwork; `app/credits/page.tsx:19` renders this on `/credits`.
- `docs/illustrations.md:21-24,42` says all 19 were replaced by photographs and none remain; `docs/sources.md:76-77` says `public/art/` was removed.
- `docs/vi-review.md:3-4` and `docs/sources.md:155` flag native review and the unverified region name `Duyên hải Nam Trung Bộ`.
- `docs/vi-review.md:45` still says no images are taken from guidebooks, contradicting `content/ui.json:51-53`.
- `components/shell.tsx:98-104` permanently displays the “needs native review” notice on Vietnamese pages.

**Next step:** Update/remove `illustrationNote`; regenerate `docs/vi-review.md` with `scripts/vi-review.mjs`; have a native Vietnamese reviewer sign off the strings and region name; then remove the footer caveat and update `docs/sources.md` to match. Keep the review artifact synchronized and cover it in the CI step above.

**Verification:** `/credits` in EN and VI must no longer claim illustrations remain; `docs/vi-review.md` must match current `content/ui.json`; no `UNVERIFIED` Vietnamese string remains.

## 3. Make search and “Don’t miss” links open the target card

**Why:** Search results and in-page “Don’t miss” links point to `#card-id`, but each card’s body is inside a closed `<details>` element. Landing on the anchor scrolls to a collapsed card, forcing an extra tap and hiding the summary/facts.

**Evidence:**
- `components/cards.tsx:24-27` places the anchor ID on the article and wraps the body in `<details>` with no `open` state.
- `components/region-view.tsx:34` links to `#${card.id}`; `scripts/build-search.mjs:23,46` generates the same fragment links for search.
- `app/globals.css:357-369` styles only `details[open]`; there is no `:target` or hash-driven opening behavior.

**Next step:** Add a small client enhancement to `InfoCard` that opens the card when the current hash matches its ID, both on initial load and on `hashchange`; keep the server-rendered `<details>` fallback so content remains usable without JavaScript.

**Verification:** Open a search result from `/` and a “Don’t miss” link: the target card must arrive expanded. Directly loading `/regions/hanoi#hoan-kiem` must also open the card.

NO APPLICATION CODE CHANGES.

---

## Independent verification

All 27 cited path/line ranges in the report were checked in the pinned checkout; each range exists
and supports its claim. The most distinctive recommendation (#3) was verified directly:

- `components/cards.tsx:24-27` puts `id={card.id}` on the `<article>` and wraps the card body in a
  `<details>` element with no `open` state.
- `components/region-view.tsx:34` and `scripts/build-search.mjs:23,46` generate `#<card.id>` links.
- `app/globals.css:357-369` styles `details[open]`; no `:target` rule or `hashchange` handler exists
  in `app/`, `components/`, or `lib/` (the only `hash` matches are an unrelated tile-colour helper in
  `components/visual.tsx`).
- Navigating to a card fragment therefore lands on a collapsed card. The proposed `InfoCard`
  enhancement is a small, verifiable fix that preserves the server-rendered fallback.

The other recommendations were also checked against source:

- Both workflows in `.github/workflows/` are push-only to old branches and call
  `scripts/revamp-images.mjs` and `scripts/photo-review-sheets.mjs`, which are absent;
  `docs/photo-selection.md:216-218` records their removal.
- `content/ui.json:73-75` contradicts `docs/illustrations.md:21-24,42`; `docs/vi-review.md:45` is
  stale relative to `content/ui.json:51-53`; `components/shell.tsx:102-104` renders the review notice
  in the Vietnamese footer (inside the cited `98-104` footer range).
- The validator gap is real, although it is currently preventive: a read-only check found all 125
  image, 8 hero, and 5 banner references present in the registry and `srcSet` files present on disk;
  all 130 registry entries had alt, credit, licence, and source fields; `public/images` totalled
  24.6 MB, under the 40 MB limit.
- Branch-protection and GitHub state come from `docs/HANDOVER.md`; this static-only run did not query
  GitHub.

## Historical failed max run (2026-12-18)

The first attempt at this demonstration used the host's configured default reasoning role
(`modelRoles.default: "dolphin/deepseek-ai/DeepSeek-V4.1-Flash:max"`, overriding
`defaultThinkingLevel: high`) with no explicit `--thinking` flag. It used the same pinned repository
and Genie revision.

```sh
omp --mode json -p "/genie" --no-session --auto-approve \
  --max-cost 0.10 --max-time 120 \
  --no-title --no-skills --no-lsp --no-extensions --offline \
  -e <repo>/src/extension.ts
```

with the pinned clone as cwd.

**Actual result:** aborted at the 120 s deadline (`"stopReason":"aborted"`,
`"errorMessage":"Deadline exceeded"`, exit 1) after **120.7 s**, with 22 assistant turns (21
tool-use plus one aborted), **140 tool calls** (`read` 91, `grep` 47, `glob` 2), 92,857 input /
22,374 output / 1,306,368 cache-read tokens (1,421,599 total; 16,305 reasoning tokens), and
**$0.027885** OMP-reported cost. The $0.10 cost cap was not reached; 115.7 s of the 120.7 s wall time
was model generation. The run emitted **no final recommendations**; it was still gathering evidence
when the deadline fired. The target checkout remained clean. The raw JSONL was preserved as
historical evidence (SHA-256 `1df3605755e995fd348080216c09778a42f9a32ee7494f3abde1b19237e11939`).

## Reasoning-level comparison

The completed comparison runs used the same pinned checkout, Genie revision, default `/genie`,
OMP 19.4.3, and `dolphin/deepseek-ai/DeepSeek-V4.1-Flash`, with `--model` given without the `:max`
suffix and an explicit `--thinking` override. They imposed no dollar cap; `--max-time 300` was a
safety ceiling and none reached it. Each used an isolated `--session-dir` to record the effective
`thinkingLevel`.

| Run | Requested / effective thinking | Outcome | Wall time | Turns | Tool calls | Tokens (input / output / cache-read) | Reasoning tokens | Cost | Recommendations |
| --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| First attempt | configured `max` / `max` | Aborted — deadline exceeded | 120.7 s | 22 | 140 | 92,857 / 22,374 / 1,306,368 | 16,305 | $0.027885 | 0 |
| Low | `low` / `low` | Completed | 74.5 s | 13 | 77 | 59,460 / 12,346 / 564,864 | 7,137 | $0.016144 | 3 |
| Medium requested | `medium` / `low`\* | Completed | 77.3 s | 16 | 91 | 45,891 / 13,233 / 605,504 | 8,231 | $0.014984 | 3 |
| High | `high` / `high` | Completed | 66.0 s | 14 | 114 | 75,585 / 13,991 / 632,128 | 8,354 | $0.019345 | 3 (+2 lower-priority) |

\* Dolphin does not accept `medium`. OMP's cached capability probe for this endpoint lists
supported efforts `low`, `high`, `xhigh`, `max` and records `medium` as rejected; the
requested-medium session recorded `thinkingLevel: "low"`. Treat this row as another low run.

### Citation accuracy and practical usefulness

“Exact” means the cited path and line range exist and support the stated claim.

| Run | Citation accuracy | Practical usefulness |
| --- | --- | --- |
| First attempt (max) | N/A — no final report | None delivered |
| Low | **27/27** exact | **High** — three distinct current issues with concrete fixes: PR CI/dead workflows, stale credits/Vietnamese review, and search links landing on collapsed cards |
| Medium requested (effective low) | **29/30** exact; `components/hero.tsx:33-35` omits line 36 (`fetchPriority="high"`) | **High** — actionable; banner lazy-loading is a current issue; image-validator hardening is preventive |
| High | **21/23** exact; `components/shell.tsx:105-107` should be 102-104 (footer review notice), and `content/images.json:56-70` should include 50-51 (`bentre` 1280 `srcSet`). The claims themselves were verified true | **High** — three top recommendations plus two lower-priority findings; strongest localization detail (18 phrasebook summaries with English copied into `vi`), validator traversal gaps, search-dialog accessibility, and a 404 page showing “Coming soon”; two citation-range slips reduce polish |

The high run's phrasebook finding is real in the data and the review artifact; `PhraseCard` itself
currently renders the phrase and English title rather than the duplicated summary, so the visible
locale impact is mainly the footer notice and review document.

### Cause and simplest solution

- **Effective reasoning level of the original run: `max`.** The host config sets
  `modelRoles.default` to `dolphin/deepseek-ai/DeepSeek-V4.1-Flash:max`, which overrides
  `defaultThinkingLevel: high`; a saved OMP session using the same role recorded `thinkingLevel:
  "max"`, and the failed run's 16,305 reasoning tokens were roughly double the 7,137–8,354 at
  low/high.
- **Primary cause: `max` reasoning plus the 120 s deadline.** The failed run spent 115.7 s of its
  120.7 s in model generation, took 22 turns, and was aborted mid-turn. The cost cap was not the
  limit ($0.027885 of $0.10).
- **Prompt and repository complexity set the workload, but do not alone explain the failure.** The
  default prompt is broad and the target is documentation-heavy (350 tracked files, ~935 KB text);
  every run read `AGENTS.md`, `AGENTS.project.md`, and `docs/HANDOVER.md` first. The max run read 74
  unique files, while the high run read 56 unique files across 114 tool calls and still finished in
  66.0 s. The same prompt produced three useful recommendations at low, low-clamped-medium, and
  high.
- **Other evidenced factor: “medium” is not a distinct level on Dolphin.** Requesting it silently
  runs at `low`, so do not rely on it as a middle tier without checking the model's thinking
  capability.
- **Simplest solution:** stop defaulting `/genie` to `max`. Remove the `:max` suffix from
  `modelRoles.default` so the configured `defaultThinkingLevel: high` applies, or pass
  `--thinking high` for one-off runs. No Genie production code or prompt change is needed. The
  demonstration above uses `--thinking low`, which had the cleanest citation record (27/27) and
  fewer tool calls (77); `--thinking high` is the faster alternative (66.0 s).

## Previous demo

The previous strict-mode demonstration on `jonschlinkert/is-odd` (OMP 19.2.1) is preserved verbatim
in [demo-is-odd.md](demo-is-odd.md).
