# US-AUDIT-03 — Prepare a negative-space inspection

As a reviewer, I want to map a change to related symbols, references and sibling files so that I can
look for missed updates and omissions outside the diff.

**Status:** Current
**Access:** Reviewer with Node.js 24.11.1 or later, target checkout and Git. PR-number/URL diffs also require `gh`; the relevant commits must be accessible locally for source-pinned evidence.
**Entry:** Run `node <skill-dir>/scripts/prepare.mjs [--target <target>] [--diff <diff>] [--include <dirs>] [--run-id <run_id>] [--out <file>]`; defaults target to current directory and output to stdout.
**Documentation:** [Negative-space skill](../../skills/skill-find-negative-space/SKILL.md)
**Source:** [Preparation CLI](../../skills/skill-find-negative-space/scripts/prepare.mjs#L733)
**Coverage:** [Preparation tests](../../skills/skill-find-negative-space/scripts/prepare.test.mjs)

## Acceptance criteria

| Input | Control | Required/default/conditions |
| --- | --- | --- |
| `--target` | Target folder | Optional; defaults to current directory. |
| `--diff` | Git base, range or PR reference | Optional; default chooses a working-tree or branch diff when possible and ignores untracked files. A missing usable base is an error. |
| `--include` | Folder path | Optional and repeatable; includes otherwise skipped sibling files. |
| `--run-id` | Run identifier | Optional; included in output metadata. |
| `--out` | Output file path | Optional; writes JSON there and creates its parent directory; otherwise JSON goes to stdout. |

- Output identifies the reviewed commit/evidence source, diff, changed files and symbols, documentation
  signals and broken anchors, outside references, untouched siblings and environment-key coverage.
- The tool may classify a non-empty change as `docs-only`, `small` or `full`. An empty diff returns
  `empty: true`; the skill says to stop for inline mode or write the specified empty report for file
  mode. Signals do not themselves establish a missed update.
- The reviewer extracts change intents, searches relevant categories and verifies candidates. The
  preparation command does not create findings or modify target files.
- An invalid flag, unusable Git reference/base, unavailable requested PR lookup or unreadable target
  root can stop preparation with an error; the reviewer corrects the input/access and reruns it.

## User flow

```mermaid
flowchart TD
    A["Reviewer chooses target and optional diff"] --> B["Run preparation script"]
    B --> C{"Diff empty?"}
    C -->|Yes| D["Stop or record the empty review as the skill directs"]
    C -->|No| E{"Preparation succeeds?"}
    E -->|No| F["Read Git, gh or target error and correct the prerequisite"]
    F --> B
    E -->|Yes| G["Inspect triage, references, symbols and sibling files"]
    G --> H["Search outside the diff and verify likely omissions"]
    H --> I["Write findings or a brief clean result"]
```

## Code flow

Scope: `prepareNegativeSpace` resolves a Git diff, extracts patch and documentation signals,
searches tracked references and reports sibling/environment context. The skill procedure owns
change-intent analysis, additional searches, hostile verification and final report writing.

```mermaid
flowchart TD
    A["parseCli parses target, diff, include, run-id and out"] --> B["resolveDiffSource and resolveDiffArgs"]
    A -->|Invalid or missing argument| X["CLI error; correct input and rerun"]
    B --> C{"Changed files?"}
    B -->|Invalid ref, unavailable gh or no usable base| X
    C -->|No| D["Return empty review metadata"]
    C -->|Yes| E["Read patch; extract symbols, anchors and env keys"]
    E --> F["Search outside references and list sibling files"]
    F --> G["Build triage and signals result"]
    D --> H{"--out supplied?"}
    G --> H
    H -->|Yes| I["Create parent directory and write JSON"]
    H -->|No| J["Write JSON to stdout"]
    I -->|Write error| X
    I --> K["Handoff signals to human omission review"]
    J --> K
```

**Code references:** [CLI](../../skills/skill-find-negative-space/scripts/prepare.mjs#L733), [diff and signal preparation](../../skills/skill-find-negative-space/scripts/prepare.mjs#L499), [skill procedure](../../skills/skill-find-negative-space/SKILL.md#steps)
