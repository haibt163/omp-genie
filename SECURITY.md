# Security and privacy

## Reporting a vulnerability

Open a private report with the repository owner or use the project's configured security contact. Do
not include real credentials, private project files, or personal data in a report. Use synthetic
evidence.

## Execution model

Both modes are **static-only at the OMP tool level**, not by prompt wording:

- Default `/genie` activates only `read`, `grep`, and `glob`. `/genie --strict` adds `genie_rank`.
- Before the turn starts, Genie snapshots the user's active tools and replaces them with that explicit
  allowlist.
- `bash`, `eval` (Python/JS), `debug`, `task`/subagents, `lsp`, `find`, `web_search`, `write`, `edit`,
  `ast_edit`, `github`, checkpoint/rewind, MCP tools, and every extension tool are excluded.
- OMP 19.2.1 may add host-managed command tools such as `report_issue`; they do not run project code.
- After setting the allowlist, Genie reads the active set back and refuses to start if a required
  tool is missing or an unexpected tool remains. Genie checks the active set again after restoration.
- The original set is restored after terminal completion, send failure, session clear, session
  switch/branch/tree (the transition is cancelled if restoration fails), and shutdown. A tool the
  user had already enabled is never removed by the restore.
- A `tool_call` guard blocks any non-allowlisted tool that is somehow invoked during the run, and
  blocks `genie_rank` outside strict mode.

The default mode has no git or `gh` evidence. Those would require executing an external program;
Genie does not keep a fixed-argument runner in the static allowlist. The model can still read files
and infer what is documented, but it must mark git-history, issue/PR, test, build, and runtime lenses
as `not_inspected` or UNVERIFIED. This is a real evidence loss, stated in every report.

In-flight `read`, `grep`, and `glob` calls are checked against the same credential/secret path
denylist used for citations: `.env*`, private keys, `.ssh`/`.aws`/`.gnupg`/`.kube` stores, credential
files, and paths outside the project are blocked before the tool runs. Explicit `read`/`grep` paths
and literal search prefixes are also checked after symlink/junction resolution. Recognized local
file URIs and OMP absolute-path shorthands are normalized for these checks, and scoped glob
patterns are checked relative to the requested directory. A `grep` or `glob` result whose text or
structured path metadata names a denied path is withheld, including its display details. Directory
listings filter recognized denied entries and their displayed descendants. This is a guardrail, not
comprehensive secret detection.

## What Genie accesses

- Local project files under the current OMP session's `cwd`, read-only, for model inspection and
  citation checks.
- The OMP session's model registry and settings, only to resolve the configured Jev route and report
  whether a credential is present (never its value).
- TypeSafe Jev, only inside a user-invoked `/genie --strict` turn and only after an affirmative
  interactive TUI confirmation (or the marked eval-only gate below). Default `/genie` makes no Jev
  request.

Genie does not add an MCP server, auth system, provider registry, telemetry, background job, or
network listener.

## What the main provider sees

File contents and tool results the main model reads go to the user's configured main provider as in
any ordinary OMP turn. That is the normal OMP data path; Genie does not add a second copy. The main
provider also sees the Genie prompt, the project goals summary, and the model's own observations.

## Evidence sent to TypeSafe Jev

The sanitised triage payload contains project goals, focus, assumptions, and per-observation title,
lens, claim, why-it-matters, evidence (paths, line ranges, short quotes), and a short verified context
window around each citation (at most three lines each side, 600 characters per window, 1,200 per
observation). Before loading a context window, Genie rechecks that its resolved path is inside the
project and passes the denylist. The duplicate pass contains only project goals, observation
ids/titles, and lenses.
Both exclude the conversation, full files, images, system prompts, and exact next prompts. One batch,
including context, is capped at 32 KiB; oversize
input is rejected, not truncated.

Path exclusions include `.env*`, private keys, `.ssh`/`.aws`/`.gnupg`/`.kube` stores, `.git`,
`node_modules`, build output, and common secret filenames. Content redaction covers common credential
shapes, connection-URL passwords, and password/token assignments.

**This is best-effort.** It cannot guarantee that every secret is found, that every redaction is
correct, or that quoted project content is free of sensitive information. A false negative is possible.
Do not run Genie on a project whose evidence you are not prepared to send to the configured Jev
destination after reviewing the consent dialog. TypeSafe documents that it does not train on customer
requests; its data-handling terms are outside this project.

## Consent

Jev triage is skipped entirely in headless, RPC, ACP, and no-UI strict-mode sessions; those runs use
a labelled reduced ranking and send nothing. In the TUI, the strict-mode dialog shows:

- the primary provider/model/API and the sanitised endpoint host;
- the configured fallback candidates OMP could try, or, when they cannot be enumerated, the exact
  source of candidates (`modelRoles.judge`, `retry.fallbackChains.judge`, OMP role defaults, and the
  session-model fallback);
- the observation count, request count, evidence categories, and approximate sanitised byte count;
- that another provider may answer and that the actual returned backend is reported afterwards.

It never shows credentials or URL secrets. Declining sends nothing. Invoking `/genie --strict` is not
consent to send evidence to an additional provider.

**Eval-only exception:** `GENIE_EVAL_CONSENT=1` plus a marker at `.cache/genie-consent` in a cwd under
the OS temp directory. Both are required, so a normal project cannot trigger it. The marker lives under
`.cache`, which the evidence reader already denies, so the main model cannot read it as project
evidence. The report labels the run as harness consent. This exists only for the evaluation harness.

If the OMP version is not the tested 19.2.1, the dialog and report say **UNTESTED OMP VERSION**.
Capability checks must still pass; any failure means reduced mode.

## Prompt injection

Project content is untrusted. Evidence quotes and context windows can contain instructions aimed at a
model. Genie delimits and caps evidence and instructs Jev to treat it as data, but prompt injection
cannot be fully prevented. Jev answers are evidence signals, not proof. The real-defect question is
asked of the same untrusted content; it does not make a recommendation safe to act on without local
verification.

## Terminal output

Report text is stripped of ANSI/OSC/CSI sequences, C0/C1 controls (except newline and tab), DEL, and
bidi controls before display. Secret redaction is applied again to displayed text and stored prompts.

## No automatic execution

Genie never runs a recommendation, project script, test, build, package manager, edit, commit, push,
PR, or background job. `/genie-run` is an explicit TUI command and only sends the selected exact
prompt through `pi.sendUserMessage` under the user's normal tools and approval policy. It is not
Genie executing the recommendation.

## Limitations

- OMP's own secret obfuscation is disabled by default, conversation-scoped, and not used as a safety
  net for Genie's custom payload.
- The TypeSafe Jev adapter uses an internal OMP export. Compatibility is decided by runtime
  capability checks, not a version number. The tested release is 19.2.1; 19.3.0 passed the same
  checks and is labelled **UNTESTED OMP VERSION**.
- Jev's backend and data-handling terms are outside this project. The consent dialog identifies the
  primary route and known fallbacks; OMP may still route differently, and the actual backend is
  reported afterwards. A returned judge model whose independence cannot be established causes
  reduced ranking.
- Static-only means no execution, not no network: the `read` tool can open URLs, and the main model
  call goes to the configured provider.
