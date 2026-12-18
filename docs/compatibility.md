# Compatibility record

Last updated: 2026-11-29. Core extension and Jev adapter are separate claims.

## Development host dependency (2026-12-18)

The development pin moves to 19.4.3 to resolve the Zod audit finding inherited through
Puppeteer and Chromium BiDi ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)).
The peer range remains >=19.2.1 <20. CI typechecking now uses the 19.4.3 declarations.
The 19.2.1 verification rows are historical. The installed host determines runtime availability,
and the judge adapter retains its existing tested version and capability gate.

## Tested

| Check | Version | Evidence | Status |
| --- | --- | --- | --- |
| Deterministic suite (`npm run check`) | 19.2.1 on Windows | 63 tests, 62 pass, 1 symlink test skipped on this host | VERIFIED |
| Remote CI matrix | 19.2.1 | CI badge on the repository: `ubuntu-latest`, `macos-latest`, `windows-latest`; 63 tests, 62 pass, 1 symlink test skipped | VERIFIED |
| Extension loads headless | 19.2.1 | `omp --mode json -p "/genie" --no-session -e src/extension.ts` completed | VERIFIED |
| Strict static-only live run | 19.2.1 | `npm run safety:live`; no bash/eval/task call, marker file absent with `--auto-approve` | VERIFIED |
| Jev capability probe | 19.2.1 and 19.3.0 | import/settings/resolve/methods/primary/shape all true; primary `typesafe/jev-1.14.0` | VERIFIED (probe only on 19.2.1) |
| Real Jev request | 19.3.0 | `/genie doctor` on a marked temp fixture; `typesafe/jev-1.14.0`, native, 365 ms, all answer ids, usage/cost | **VERIFIED** (harness consent) |
| Route probe | 19.3.0 | `scripts/judge-route-probe.ts`; native, 369 ms, 402 input / 71 output, $0.000016884 | **VERIFIED** |
| v3 held-out evaluation | 19.3.0 | 36 valid runs (3 repetitions × 4 fixtures × 3 arms); C' passed 4/4 pre-registered criteria vs B; A+ beat C' on recall and cost | **VERIFIED** (synthetic suite) |
| Second stronger chat model | 19.3.0 | `omp models --json --kind all` lists one chat model: `dolphin/deepseek-ai/DeepSeek-V4.1-Flash` | **NOT RUN** (no second model available) |
| Interactive TUI consent dialog | 19.3.0 | Real TUI in an isolated temp `USERPROFILE`/home on a dummy fixture: dialog named destination and fixed state, decline returned `Consent was declined`, accept returned `VERIFIED`, `typesafe/jev-1.14.0`, native, 544 ms, $0.000018; OMP user config/auth hashes unchanged | **VERIFIED** (live UI) |

The capability probe is not a Jev request. The doctor and route probe are. They prove the network path
and answer-id validation. The interactive row is a real TUI session: the decline path and the accept
path were both exercised, and no OMP global/user config or credential file changed.

## Version table

| Version | Core extension | Jev capability probe | Jev network | Classification |
| --- | --- | --- | --- | --- |
| 19.2.1 | Tested: deterministic + live static | Passed 2026-11-27 | Not observed on this version | Tested / probe passed |
| 19.3.0 | Live static and Jev triage run | Passed 2026-11-29 | **VERIFIED** | Probe passed / network verified; still labelled untested |
| 19.3.1–19.x | Untested, warning | Not run | Allowed only if probe passes; dialog/report say **UNTESTED OMP VERSION** | Untested-with-warning |
| < 19.2.1 | Unsupported | Not run | Disabled if probe fails | Capability-failing (expected) |
| >= 20 | Untested, warning; peer range excludes npm install | Not run | Source `-e` only; allowed only if probe passes; dialog/report say **UNTESTED OMP VERSION** | Untested-with-warning (source only) |
| Any version where import, `resolveJudge`, settings, judge resolution, required methods, primary model, or adapter-shape checks fail | Core report still works | Fails | **Reduced ranking** | Capability-failing |

No range is labelled tested because one release passed. The tested claim is 19.2.1 only; 19.3.0 has
live network evidence but remains labelled untested for the adapter.

## Probe definition

`src/judge.ts:probeJudge` checks, in order:

1. `@oh-my-pi/pi-coding-agent/judgment` imports.
2. `resolveJudge` is a function.
3. `ctx.modelRegistry.mirrorInputs().settings` is non-null.
4. `resolveJudge({ settings, registry, sessionModel, sessionId, purpose: "genie" })` returns a handle.
5. The handle has `withCandidate` or `judge`, and `primaryModel` is callable.
6. `primaryModel()` returns provider, model id, API, and base URL.
7. The adapter's own `noul`/`choice` question and answer shape round-trips through the Jev parser.
8. The primary model is not the active model's family.

Steps 1–7 are required for any Jev use. Step 8 refuses a non-independent answer. The actual result
must separately contain provider, model, API, and every expected answer id; otherwise the whole run is
reduced.

## Reproduce

```sh
npm ci
npm run check
GENIE_SAFETY_EVAL=1 npm run safety:live
omp --mode json -p "/genie-canary" --no-session -e scripts/omp-capability-probe.ts
```

The manual GitHub Actions capability canary was deleted in this pass without a run. The probe above
is the supported manual check; it needs no credentials and records the same capability result.

## OMP 19.4.3 scripted runtime check (2026-12-17)

On Windows, `omp --version` returned `omp/19.4.3`. With `GENIE_SAFETY_SCRIPTED=1 npm run safety:live`,
default `/genie` ran `read` and returned a citation. `/genie --strict` ran `read` and `genie_rank`,
verified a fixture citation, and returned a labelled reduced report because interactive consent was
unavailable. Both runs started with `bash` enabled, checked the active set during Genie, restored
the original set at terminal `agent_end`, and left the fixture execution marker absent with
`--auto-approve`. OMP exposed the host-managed `report_issue` tool during Genie.

`/genie-canary` with the same local model and isolated state passed the import, settings, resolution,
method, primary model, and answer-shape checks. It declined the judge route because the fixture's
fallback resolved to the active model family. Actual TypeSafe transport and interactive consent on
19.4.3 remain unverified. The adapter still labels 19.4.3 **UNTESTED OMP VERSION**.

## OMP 19.4.3 offline follow-up (2026-12-18)

**VERIFIED:** Local scripted checks of both Genie modes passed again. An isolated Windows TUI
used two in-process fixture models with different families. The real Genie consent dialog appeared,
decline returned the labelled reduced report, and the original active tools were restored. The
alternate model was configured to fail if its transport were invoked. The capability canary with
the independent local route passed all seven adapter checks. A separate actual-runtime probe
confirmed that a synthetic same-family fallback produced reduced ranking and that native and
prompted judge adapters accepted the revised duplicate labels.

These checks used synthetic evidence and local transports. **UNVERIFIED:** Real provider-backed
execution and live TypeSafe responses on 19.4.3. The owner selected offline-only verification.
