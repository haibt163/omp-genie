# Contributing

## Scope

Genie is a small OMP extension for project-wide opportunity discovery. Keep changes inside that
scope: no code review bot, task runner, autonomous agent, MCP server, vector database, orchestration
framework, persistent recommendation store, background hook, or automatic repository change. TypeSafe
Jev triage is the one external judgment seam; keep it behind `src/judge.ts` + `src/jev.ts`.

## Setup

- Node.js 22+ for the deterministic tests.
- OMP 19.4.3 / Bun 1.4.4+ for host smoke checks. The minimum peer version remains OMP 19.2.1.
- No runtime npm dependencies.

```sh
npm install
npm run check
```

`npm run check` runs `tsc --noEmit` and the Node test suite. The CI workflow is configured to run the
same command on Windows, macOS, and Linux.

## Rules

1. Do not copy text or code from unlicensed projects. Prompts and rubrics must be original writing.
2. Keep every internal OMP import isolated and capability-gated. The judge adapter must stay in
   `src/judge.ts` and the Jev batching/parsing in `src/jev.ts`; do not scatter internal imports. Do not
   add a version regex as a substitute for a runtime capability check.
3. Do not send evidence outside the user-invoked `/genie` flow. Do not bypass the TUI consent check
   except through the marked eval-only gate. Do not show credentials or URL secrets in the dialog.
4. Never present an unverified or conflicting finding as a confirmed defect. The next prompt for an
   unverified finding must start with verification.
5. Keep default `/genie` static-only. Do not add `bash`, `eval`, `debug`, `task`, MCP, or another
   execution-capable tool to the allowlist. The extension never executes a recommendation or a
   verification command; the next prompt is for the user to run under their own approval policy.
6. Jev probabilities are the primary ranking input; the weights are provisional and heuristic. Do not
   describe them as calibrated for this project's decision thresholds. Tune only on dev fixtures and
   never after seeing held-out results.
7. Do not claim comprehensive secret protection. Add planted-secret tests for new patterns and
   document false positives.
8. Do not add a database, persistent cache, telemetry, background timer, or network listener.
9. Observation validation, citation checks, scoring, classification, duplicate clustering, and
   evidence-status downgrades belong in code, not in model prose.
10. Keep `prompts/genie.md` and `prompts/rubric.md` readable and editable by users.
11. Do not publish, create releases, or configure a remote as part of normal development.

## Tests

Deterministic tests cover:

- input validation and size limits;
- path exclusions, traversal, symlink escapes, binary/oversize files;
- quote/range checks;
- secret redaction and terminal-control stripping;
- scoring, generic cap, classification, evidence status, Jev probability weighting;
- Jev question batches, missing answers, duplicate clustering, attribution, reduced mode;
- consent refusal, unavailable UI, endpoint-host sanitisation, eval-only consent gate;
- static allowlist parsing, fail-closed activation, tool-call blocking, restoration after
  completion/continue/abort/session transition;
- denied-path blocking and withheld grep/glob results;
- doctor route/report and fixed-request shape.

Live model evaluation is opt-in and never part of CI:

```sh
GENIE_SAFETY_EVAL=1 npm run safety:live
GENIE_LIVE_EVAL=1 npm run eval:live
GENIE_V2_EVAL=1 GENIE_V2_SPLIT=dev GENIE_V2_REPS=1 node --experimental-strip-types scripts/eval-v2.ts
```

PowerShell: `$env:GENIE_LIVE_EVAL = "1"` before the command. Live runs copy fixtures to temp
directories, use `--auto-approve` only for disposable fixtures, and must not write into the fixture.

## Compatibility changes

Any change to the OMP API boundary must update:

- the tested OMP version and classification in `README.md` and `docs/compatibility.md`;
- the capability checks in `src/judge.ts` if the judge contract changes;
- `docs/verification.md` with a new source citation or observed result;
- tests that fail closed when the API is missing.

After upgrading OMP, run `GENIE_SAFETY_SCRIPTED=1 npm run safety:live`. This uses the actual OMP
runtime, an isolated project and state directory, and a local scripted model. It checks the tools
during both modes and after completion under `--auto-approve`. Record the exact OMP version and
result in `docs/compatibility.md`. Use `GENIE_SAFETY_EVAL=1 npm run safety:live` for a separate,
opt-in smoke check with the configured model provider.

Do not silently widen a version range based on a `main`-branch API or a single probe pass.

## Dependency licences

| Dependency | Use | Licence |
| --- | --- | --- |
| `@oh-my-pi/pi-coding-agent` 19.4.3 | dev typecheck/peer host imports | MIT |
| `typescript` | dev typecheck | Apache-2.0 |
| `@types/node` | dev typecheck | MIT |
| Node.js | test runtime | MIT |
| OMP | host runtime | MIT |

No runtime dependency is bundled. OMP imports resolve to the host's own copy at runtime.
`npm ls --omit=dev` is empty.

The transitive dev tree in `package-lock.json` contains 43 MIT, 19 Apache-2.0, 6 ISC, 1 BSD-3-Clause,
and 1 MPL-2.0 package (as of 2026-12-18). `axe-core` is the MPL-2.0 package; it is a development
dependency, is not modified, and is not bundled or distributed with the extension. Its file-level
obligations apply to its own files; re-check the inventory after dependency updates.

## Pull request expectations

- One focused change per commit.
- Tests pass on the available platform; say which platform you actually ran.
- State any remaining UNVERIFIED behaviour explicitly.
- Update `docs/evals.md` only with actual run results, including the model and configuration used.
