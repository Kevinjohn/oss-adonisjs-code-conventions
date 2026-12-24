# US-AUDIT-02 — Prepare an implicit-state inspection

As a reviewer, I want to index state fields, storage keys and schema guards so that I can trace
their lifecycle and check for impossible, partial or stranded states.

**Status:** Current
**Access:** Reviewer with Node.js 24.11.1 or later and a target checkout; when run outside a Git checkout, the tool walks the filesystem.
**Entry:** Run `node <skill-dir>/scripts/prepare.mjs [--target <target>] [--include <dirs>] [--run-id <run_id>] [--out <file>]`; defaults target to the current directory and output to stdout.
**Documentation:** [Implicit-state skill](../../skills/skill-find-implicit-state/SKILL.md)
**Source:** [Preparation CLI](../../skills/skill-find-implicit-state/scripts/prepare.mjs#L586)
**Coverage:** [Preparation tests](../../skills/skill-find-implicit-state/scripts/prepare.test.mjs)

## Acceptance criteria

| Input | Control | Required/default/conditions |
| --- | --- | --- |
| `--target` | Target folder | Optional; defaults to current directory. |
| `--include` | Folder path | Optional and repeatable; includes otherwise skipped paths. |
| `--run-id` | Run identifier | Optional; included in output metadata. |
| `--out` | Output file path | Optional; writes JSON there and creates its parent directory; otherwise JSON goes to stdout. |

- The JSON records target and commit when available, included paths, source/migration/unreadable
  counts, sharding recommendation and bounded schema/state signals. Capped signal groups include
  a total count beside the returned sample.
- Signals cover migration guards, clusters of boolean/nullable fields, module mutable state, class
  state, UI state clusters, lifecycle comparisons and storage keys. The results are signals, not
  findings or proof that a lifecycle is defective.
- The reviewer traces writers and readers, builds the skill's state-transition table, and performs
  its hostile verification. Preparation does not edit source or produce a review verdict.
- Invalid CLI arguments or an unusable target stops preparation with an error; source and migration
  read failures are counted in output for review.

## User flow

```mermaid
flowchart TD
    A["Reviewer chooses a target and optional includes"] --> B["Run preparation script"]
    B --> C{"Preparation succeeds?"}
    C -->|No| D["Read error and correct target or Git access"]
    D --> B
    C -->|Yes| E["Read the state signal index and sharding recommendation"]
    E --> F["Trace state writers, readers, reset and teardown"]
    F --> G["Complete transition analysis and hostile review by hand"]
    G --> H["Write findings and disproved-candidate notes"]
```

## Code flow

Scope: `prepareImplicitState` scans eligible source and migration files and emits capped signal
groups. State lifecycle tracing and finding verification are the human handoff in the skill.

```mermaid
flowchart TD
    A["parseCli parses target, include, run-id and out"] --> B["prepareImplicitState lists source and migrations"]
    A -->|Invalid or missing argument| X["CLI error; correct input and rerun"]
    B -->|Fatal target or setup error| X
    B --> C["Scan source fields, mutable state, UI state and lifecycle signals"]
    B --> D["scanMigrationGuards reads migration constraints"]
    C --> E["Combine and cap signals; calculate summary"]
    D --> E
    E --> F{"--out supplied?"}
    F -->|Yes| G["Create parent directory and write JSON"]
    F -->|No| H["Write JSON to stdout"]
    G -->|Write error| X
    G --> I["Handoff index to human lifecycle review"]
    H --> I
```

**Code references:** [CLI](../../skills/skill-find-implicit-state/scripts/prepare.mjs#L586), [preparation and migration scan](../../skills/skill-find-implicit-state/scripts/prepare.mjs#L493), [skill procedure](../../skills/skill-find-implicit-state/SKILL.md#steps)
