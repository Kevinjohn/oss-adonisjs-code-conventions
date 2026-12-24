# US-AUDIT-01 — Prepare an emergent-properties inspection

As a reviewer, I want to prepare a source map of interaction signals so that I can trace how
multiple behaviors combine into system-level properties.

**Status:** Current
**Access:** Reviewer with Node.js 24.11.1 or later and a target checkout; Git history enhances co-change signals but is not required for a filesystem scan.
**Entry:** Run `node <skill-dir>/scripts/prepare.mjs [--target <target>] [--include <dirs>] [--run-id <run_id>] [--out <file>]`; defaults target to the current directory and output to stdout.
**Documentation:** [Emergent-properties skill](../../skills/skill-find-emergent-properties/SKILL.md), [lens catalog](../../house/emergent-properties.md)
**Source:** [Preparation CLI](../../skills/skill-find-emergent-properties/scripts/prepare.mjs#L600)
**Coverage:** [Preparation tests](../../skills/skill-find-emergent-properties/scripts/prepare.test.mjs)

## Acceptance criteria

| Input | Control | Required/default/conditions |
| --- | --- | --- |
| `--target` | Target folder | Optional; defaults to current directory. |
| `--include` | Folder path | Optional and repeatable; includes otherwise skipped paths. |
| `--run-id` | Run identifier | Optional; included in output metadata. |
| `--out` | Output file path | Optional; writes JSON there and creates its parent directory; otherwise JSON goes to stdout. |

- Preparation reports the target, commit when available, included paths, source/test/unreadable file
  counts, sharding recommendation, gravity wells, co-change clusters and bounded signal groups.
- Signals include boolean clusters, catch blocks, awaited calls in loops, unbounded `Promise.all`,
  queries without limits, bare clock calls and capability gates. Capped signal groups include the
  total count beside the returned sample. A preparation result is an index, not a finding or review
  verdict.
- Invalid CLI arguments, an unusable target or missing lens catalog stops preparation with an
  error; readable files that cannot be scanned are counted in output. The reviewer follows the
  skill's procedure to inspect signals and verify candidates; preparation itself does not judge code.

## User flow

```mermaid
flowchart TD
    A["Reviewer chooses a target and optional includes"] --> B["Run preparation script"]
    B --> C{"Preparation succeeds?"}
    C -->|No| D["Read error and restore target, Git or lens catalog prerequisite"]
    D --> B
    C -->|Yes| E["Read JSON signal index and sharding recommendation"]
    E --> F["Use skill lenses to trace interactions and verify candidates"]
    F --> G["Human reviewer writes findings or a concise clean result"]
```

## Code flow

Scope: `prepareEmergentProperties` reads target files, derives source relationships and aggregates
bounded signals. Its final output feeds the human review procedure, which owns candidate judgment.

```mermaid
flowchart TD
    A["parseCli parses target, include, run-id and out"] --> B["prepareEmergentProperties lists target files"]
    A -->|Invalid or missing argument| X["CLI error; correct input and rerun"]
    B -->|Fatal target or catalog error| X
    B --> C["Read source; scanSourceSignals and resolve imports"]
    C --> D["Compute co-change clusters and aggregate signals"]
    D --> E["Return counts, signals and sharding recommendation"]
    E --> F{"--out supplied?"}
    F -->|Yes| G["Create parent directory and write JSON"]
    F -->|No| H["Write JSON to stdout"]
    G -->|Write error| X
    G --> I["Handoff signal index to human skill procedure"]
    H --> I
```

**Code references:** [CLI](../../skills/skill-find-emergent-properties/scripts/prepare.mjs#L600), [preparation and signal aggregation](../../skills/skill-find-emergent-properties/scripts/prepare.mjs#L494), [skill review procedure](../../skills/skill-find-emergent-properties/SKILL.md#steps)
