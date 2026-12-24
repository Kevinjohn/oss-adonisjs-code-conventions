# US-MAINT-01 — Validate changed repository files before a full run

As a repository maintainer, I want one command to validate the current branch and worktree so that
I can catch local check failures before spending time on the full test suite.

**Status:** Current
**Access:** Repository maintainer with Git, pnpm and Node.js 24.11.1 or later.
**Entry:** From this checkout run `PNPM_CONFIG_LOCKFILE=false pnpm check:changed [--static] [base]`; `base` defaults to `origin/main`.
**Documentation:** [Changed-file validation](../../README.md#quick-usage)
**Source:** [Argument parsing, planning and execution](../../scripts/check-changed.mjs)
**Source revision:** `aadd528361983e8172627767556d665c7523cce2`
**Coverage:** [Runner tests](../../scripts/check-changed.test.mjs)

## Acceptance criteria

| Input | Control | Required/default/conditions |
| --- | --- | --- |
| `--static` | Static-mode flag | Optional; checks changed test files but never expands to the full suite. |
| `base` | Git ref | Optional; defaults to `origin/main`; one ref is required, not a range. Selection starts at its merge base with `HEAD`. |

- The selected set includes committed, staged and unstaged tracked changes, plus untracked non-ignored files. Renames retain both paths for planning; deletions still select applicable suites. `node_modules/` is ignored as generated package-manager output.
- Both modes run Git whitespace checks on the final tracked worktree contents and untracked files, JavaScript syntax checks on changed existing JavaScript files, and JSON parsing on changed existing JSON files.
- In full mode, source or configuration changes run `pnpm test`. Test-only changes run `pnpm run test:files -- <changed files>`. A removed or renamed test selects the full suite because the repository's fixed test list may still reference its old path.
- Static mode runs changed test files by name and prints a skip for full-suite expansion. If there are no changed test files, it says so.
- The runner explicitly skips formatter, lint, type-check and documentation build because none is configured in this repository. A skip is not a passing gate.
- Each executed test step reports native TAP test totals minus skipped and todo cases. The runner sets a scoped accounting flag so its preload adds an empty suite marker; this prevents Node's synthetic empty-file wrapper from counting as a test without changing ordinary test runs. A selected set with zero executed cases fails. Child checks have a fixed timeout; timed-out POSIX process groups are retired with TERM, then KILL, with a bounded confirmation period.
- If SIGINT or SIGTERM arrives during a child check, the runner requests owned-tree cleanup and waits for a bounded retirement attempt. It reports cleanup failure if the child tree remains, stops remaining checks and exits 130 or 143, respectively.
- A successful run exits 0, a failed check exits 1, and invalid arguments, unsupported Node versions or an unknown base exit 2 with a useful message.

## User flow

```mermaid
flowchart TD
    A["Maintainer edits or stages a repository change"] --> B["Run check:changed with an optional base and static flag"]
    B -->|SIGINT or SIGTERM during a child check| N["Read cleanup outcome; remaining checks stop; exit status 130 or 143"]
    B --> C{"Arguments, Node version and base valid?"}
    C -->|No| D["Read the usage or prerequisite error; correct it and rerun"]
    C -->|Yes| E["Review selected committed and worktree paths"]
    E --> F["Run whitespace and applicable syntax checks"]
    F --> G{"Tests selected?"}
    G -->|Changed tests only| H["Run the named test files"]
    G -->|Source or configuration in full mode| I["Run the repository test suite"]
    G -->|No| J["Read explicit skips for unconfigured checks"]
    H --> K{"Every executed check passes and tests ran?"}
    I --> K
    J --> K
    K -->|No| L["Read the failed step and log tail; fix the change and rerun"]
    K -->|Yes| M["Continue with the remaining review or batch run"]
```

## Code flow

Scope: `check-changed.mjs` plans from Git path metadata, runs configured repository commands and
reports skipped checks. `runChild` owns each active child, deadline and signal handlers; it completes
a bounded cleanup attempt before `runCheck` returns. `stopOnInterrupt` then reports interruption and
stops later checks. Cleanup can fail and is reported. The command does not edit target source; the
maintainer owns corrections.

```mermaid
flowchart TD
    A["CLI calls parseArgs and assertSupportedNode"] --> B{"Preflight valid?"}
    B -->|No| X["Print refusal; exit 2"]
    B -->|Yes| C["resolveBase and collectChanges from merge-base, HEAD and untracked paths"]
    C --> D["buildPlan classifies sources, config, docs and tests"]
    D --> E["whitespaceCheck final tracked diff and untracked files"]
    D --> F["Run Node syntax and JSON parse checks for existing changed files"]
    D --> G{"Test selection?"}
    G -->|Static/test-only with changed tests| H["pnpm run test:files with explicit paths"]
    G -->|Full mode source/config| I["pnpm test"]
    G -->|No tests or static suite expansion| J["Print explicit test skip"]
    E --> P{"Did an active child check return interrupted?"}
    F --> P
    H --> P
    I --> P
    J --> P
    P -->|Yes| Q["stopOnInterrupt reports interruption; stop remaining checks; set exit 130 or 143"]
    P -->|No| K["Print normal pass/fail/skip steps and test count"]
    K --> L{"Any check failed or zero tests?"}
    L -->|Yes| M["Exit 1"]
    L -->|No| N["Exit 0"]
```

**Code references:** [CLI, Git selection, pure plan and execution](../../scripts/check-changed.mjs), [scoped test-accounting preload](../../scripts/test-file-accounting.mjs), [package scripts](../../package.json), [selection and CLI tests](../../scripts/check-changed.test.mjs)
