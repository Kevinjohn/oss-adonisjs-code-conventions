# US-CHECK-02 — Record a repository-specific departure

As an application or package author, I want to link an agreed checklist departure to its numbered
decision entry so that the checker can distinguish an accepted exception from an open finding.

**Status:** Current
**Access:** Maintainer of the checked repository; an item must already have an agreed decision in an issue.
**Entry:** Add `conventions.config.json` with `departures.entries` containing `entry`, `item`, and optional `path`; `departures.file` and `departures.heading` are optional.
**Documentation:** [Departure configuration](../../README.md#departures--repo-specific-rules), [workflow](../../workflow.md#tiers)
**Source:** [Departure validation and matching](../../scripts/check-conventions.mjs#L1041)
**Coverage:** [Convention checker tests](../../scripts/check-conventions.test.mjs)

## Acceptance criteria

| Input | Control | Required/default/conditions |
| --- | --- | --- |
| `departures.file` | Config path | Optional; defaults to `DECISIONS.md`, the repository's numbered departure list. |
| `departures.heading` | Heading string | Optional; restricts lookup to the named heading. Without it, the full file is searched. |
| `departures.entries` | Array of departure links | Optional; defaults to no links. |
| `departures.entries[].entry` | Integer entry number | Required for each link; entry must exist exactly once in the selected list. |
| `departures.entries[].item` | Checklist item ID | Required; item must exist. |
| `departures.entries[].path` | Repository path prefix | Optional; narrows the finding paths the departure covers. |

- The list entry is decided before the code change that needs it. Law items require an **Aligning**
  entry that names an issue; a rule uses a numbered decision entry.
- A departure that covers no finding is reported as an error. Fixing the code may therefore require
  removing a stale config entry.
- The checker reports covered findings separately; an entry does not change the checklist wording.

## User flow

```mermaid
flowchart TD
    A["Maintainer records the decision in an issue and numbered list entry"] --> B["Add the item and optional path to conventions.config.json"]
    B --> C["Run check-conventions"]
    C --> D{"Entry valid and covers a finding?"}
    D -->|No| E["Read the configuration error; correct the entry or remove a stale link"]
    E --> C
    D -->|Yes| F["See the finding under covered departures"]
```

## Code flow

Scope: the checker validates configured links against the local checklist and departure file,
matches item and path, then reports unused links. The issue's decision process is a human handoff.

```mermaid
flowchart TD
    A["checkRepository(repository)"] --> B["readDepartures reads conventions.config.json"]
    B --> C["Validate numbered entry, item and Law Aligning condition"]
    C --> D["Match links to findings by item and path prefix"]
    D --> E{"Link matched any finding?"}
    E -->|No| F["Add stale-link error"]
    E -->|Yes| G["Return finding in covered results with entry number"]
```

**Code references:** [Configuration parser and entry checks](../../scripts/check-conventions.mjs#L1041), [matching and unused-link errors](../../scripts/check-conventions.mjs#L1134), [README example](../../README.md#departures--repo-specific-rules)
