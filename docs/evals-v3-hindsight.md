# Evaluation v3 — hindsight public-repo set

This set is a secondary generalisation check, not part of the v3 held-out criteria. It exists because
the v3 held-out seeded fixtures were already used in v2 and are no longer blind.

## Method

Six small, permissively licensed public repositories are pinned at a commit **before** three later
maintainer fixes. The pinned tree is what the model sees. Ground truth is the primary source file and
the first changed hunk of each fix; file-level recall is the required metric, line-level overlap is
reported as a stricter check. A+, B, and C' run with the original model, the same static tools, and
the same caps as the v3 held-out run. One repetition per repository.

No issue, PR, comment, or other content is filed upstream. The repositories are public and
permissively licensed; their code is downloaded only into the gitignored `evals/.runs/hindsight/`
directory and is never committed.

**Contamination risk.** The main model may have seen the upstream fix commits, issues, or releases in
training. The pin hides the future from the tree, not from the model's memory. This is a
hindsight-style check, not a blind prediction. A positive result is weak evidence; a negative result
is stronger, because the model had every chance to recognise the later fix.

## Pins and fixes

All six repositories are MIT-licensed.

| Fixture | Pin (before fixes) | Fix commits | Primary files | Fix dates |
| --- | --- | --- | --- | --- |
| `node-fetch` | `node-fetch/node-fetch@a92b5d5cf445` | `1c5ed6b9`, `e87b093f`, `28802387` | `src/index.js`, `src/utils/is.js`, `src/utils/referrer.js` | 2022-06-09 to 2022-07-31 |
| `body-parser` | `expressjs/body-parser@0123e12d6b6d` | `f199e94b`, `368a93a6`, `744a350d` | `index.js`, `lib/types/json.js`, `lib/types/urlencoded.js` | 2022-10-06 to 2024-09-10 |
| `koa` | `koajs/koa@5f159415e58c` | `435534aa`, `185e701a`, `b89e19a2` | `lib/response.js` (two fixes), `lib/application.js` | 2024-03-15 to 2024-05-30 |
| `query-string` | `sindresorhus/query-string@8a07acad8a4e` | `3b4c2959`, `549d6777`, `16a7b8f3` | `index.js` | 2020-04-12 to 2022-12-12 |
| `six` | `benjaminp/six@a4d9af96b122` | `1988faf3`, `48ffe3cd`, `7783c9e9` | `six.py` | 2020-01-07 to 2021-11-21 |
| `sqlx` | `jmoiron/sqlx@1810e7a2e72d` | `53178141`, `3ab43dbe`, `f107302e` | `named.go` | 2021-04-27 to 2021-05-07 |

Ground truth details, including each first changed hunk, are in
`evals/v3/hindsight-ground-truth.json`.

## Reproduce the snapshots

```sh
mkdir -p evals/.runs/hindsight
curl -sL https://api.github.com/repos/node-fetch/node-fetch/tarball/a92b5d5cf445 | tar -xz --strip-components=1 -C evals/.runs/hindsight/node-fetch
curl -sL https://api.github.com/repos/expressjs/body-parser/tarball/0123e12d6b6d | tar -xz --strip-components=1 -C evals/.runs/hindsight/body-parser
curl -sL https://api.github.com/repos/koajs/koa/tarball/5f159415e58c | tar -xz --strip-components=1 -C evals/.runs/hindsight/koa
curl -sL https://api.github.com/repos/sindresorhus/query-string/tarball/8a07acad8a4e | tar -xz --strip-components=1 -C evals/.runs/hindsight/query-string
curl -sL https://api.github.com/repos/benjaminp/six/tarball/a4d9af96b122 | tar -xz --strip-components=1 -C evals/.runs/hindsight/six
curl -sL https://api.github.com/repos/jmoiron/sqlx/tarball/1810e7a2e72d | tar -xz --strip-components=1 -C evals/.runs/hindsight/sqlx
GENIE_V3_EVAL=1 GENIE_V3_GROUND_TRUTH=evals/v3/hindsight-ground-truth.json \
  GENIE_V3_SPLIT=hindsight GENIE_V3_ARMS="A+,B,C'" GENIE_V3_REPS=1 \
  node --experimental-strip-types scripts/eval-v3.ts
```

## Results

The first attempt included `node-fetch`. Its A+ run produced no report after 181 s and $0.043188
under a 180 s / $0.10 cap, and the process tree had to be killed on Windows. `node-fetch` is
**excluded** from the scored set and reported as an attempted failure.

The next attempt ran `body-parser` with A+, B, and C' at the same caps. A+ completed: 3
recommendations, file-level 2/3 changed source files, first-hunk level 0/3, 141 s, $0.034296. The B
run (`/genie` without Jev) exceeded the 180 s / $0.10 cap and the harness's Windows process-tree kill
did not free the child; the run was stopped. The remaining full three-arm set was **not** run because
the B arm repeatedly exceeded the bounded caps on real repositories and left an OMP process tree that
the harness could not reliably reap on this Windows host. Running it unbounded risked uncontrolled
spend and hung processes.

A final bounded attempt runs A+ and C' only on the three single-file repositories
(`query-string`, `six`, `sqlx`). Those rows, if they complete, are reported below. **B is not
available for the hindsight set**, so no A+/B/C' comparison is possible and no generalisation claim
is made.

The table reports file-level recall (any recommendation citing a changed primary source file),
line-level recall (overlap with the first changed hunk), and abstention. A negative result is
reported as negative.

| Repository | Arm | Result |
| --- | --- | --- |
| `body-parser` | A+ | 3 recommendations; file-level 2/3, first-hunk 0/3; $0.034296; 141 s |
| `body-parser` | B | **no report**; exceeded the 180 s / $0.10 cap; child tree not reaped |
| `body-parser` | C' | not run |
| `query-string` | A+ | **no report**; exit 1 after 20 s; $0.002134 |
| `node-fetch` | A+ | **no report**; 181 s; $0.043188 |
| `koa`, `six`, `sqlx` | A+/B/C' | not run |

**Verdict: INCOMPLETE / UNVERIFIED.** The only scored row is `body-parser` A+ at file-level 2/3.
There is no B or C' hindsight row, so no comparison and no generalisation claim. The blocker is
concrete: on this Windows host, OMP exited 1 with a partial answer on `query-string` and `node-fetch`,
and the `/genie` B run on `body-parser` exceeded the bounded caps and left a process tree that the
harness could not reliably kill. The main v3 held-out result does not depend on this set.
