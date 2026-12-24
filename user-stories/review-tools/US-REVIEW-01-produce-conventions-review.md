# US-REVIEW-01 — Prepare, conduct and report a conventions review

As a reviewer, I want to prepare a scoped run, record item results and build its report so that a
conventions review has checked scope, reproducible evidence and validated findings.

**Status:** Current
**Access:** Reviewer with Node.js 24.11.1 or later, Git and a local target checkout plus the conventions skill's repository checkout.
**Entry:** Follow [the review skill](../../skills/adonisjs-conventions-review/SKILL.md); use `node <skill-dir>/scripts/report.mjs list [application|package|frontend]`, `section <slug>`, `item <id>`, `prepare <run-dir>` and `build <run-dir> [--previous <findings.json>]` as directed.
**Documentation:** [Review skill](../../skills/adonisjs-conventions-review/SKILL.md), [workflow](../../workflow.md)
**Source:** [Report CLI](../../skills/adonisjs-conventions-review/scripts/report.mjs#L1158)
**Coverage:** [Report script tests](../../skills/adonisjs-conventions-review/scripts/report.test.mjs)

## Acceptance criteria

| Input | Control | Required/default/conditions |
| --- | --- | --- |
| `target` | Review target folder | Defaults to current directory; the nearest application, package or frontend root is selected. Several roots require separate runs. |
| `diff` | Base branch or commit | Optional; absent means all tracked files. A branch review uses the base branch. Only changed lines are in scope. |
| `scope` | `code`, `tests` or `both` | Defaults to `both`; controls which files are reviewed. |
| `sections` | Section slugs, part or `all` | Defaults to all sections for the detected kind; scope and kind filter applicable sections. |
| `include` | Additional folder paths | Optional; brings default-excluded prose, docs or folders into review. |
| `model` | Reviewer model label | Optional; default is specified by the skill for supported agents or the current reviewer elsewhere. |
| `departures` | Departure-list path | Optional; use target config/heading discovery when omitted. |
| `previous` | Prior `findings.json` path | Optional; report build reconciles resolved findings against it. |

- `prepare` writes the scoped `files.json` and one mechanical check record per applicable section
  under `.conventions-review/<UTC time>/`. A run folder has a `run.json` describing the root,
  scope, sections and other selected options. With no files in scope, the procedure stops.
- Preparing a changed snapshot archives prior section records and report outputs. Each human section
  record carries the current `files.json` generation; build rejects stale generations or changed
  scope/content and requires a fresh preparation and review.
- Human section reviewers read all selected files, record each item once and quote findings. The
  first `build` validates those records and creates a verification queue only when findings need
  verification. A different human verifier records each verdict in the section record; a second
  `build` validates those verdicts and refreshes the report. `verify.json` exists only while there
  are findings to verify; `unclear.md` exists only when unclear cases were recorded.
- Findings are checklist results, not bugs or severity ratings. The reviewer reports the counts and
  sections with no files in scope; invalid records must be corrected before the report is accepted.
- The skill reads target files and writes only the run folder/report artifacts; it does not edit
  target code, create issues or fix findings.

## User flow

```mermaid
flowchart TD
    A["Reviewer chooses target, diff, scope and sections"] --> B["Run report prepare"]
    B --> C{"Files in scope?"}
    C -->|No| D["Stop: no files to review"]
    C -->|Yes| E["Assign sections; human reviewers inspect files and checks"]
    E --> F["Write one result per checklist item and evidence for findings"]
    F --> G["Run first report build"]
    G --> H{"Records accepted?"}
    H -->|No| I["Correct rejected records and build again"]
    I --> G
    H -->|Yes| J{"Any findings need verification?"}
    J -->|Yes| K["A different verifier checks each finding against source and records verdicts"]
    K --> L["Run report build again"]
    J -->|No| M["Read report.md and findings.json"]
    L --> N["Read final report and any unclear.md"]
```

## Code flow

Scope: `report.mjs` lists guidance, snapshots scope and supported checks, validates human-written
section records, and renders outputs. Human reviewers and verifiers own the middle steps; code does
not inspect target code for human judgments. The target checkout and Git provide review scope; this
tool does not fetch GitHub PR metadata.

```mermaid
flowchart TD
    A["report.mjs parses command and arguments"] --> B{"list, section, item, prepare or build?"}
    B -->|prepare| C["prepare derives roots, files and checks"]
    C --> D["Human reviewers write section records"]
    D --> E["First build validates records, quotes and scope"]
    E --> F{"Records valid?"}
    F -->|No| G["Report validation errors; correct records and retry"]
    G --> E
    F -->|Yes| H{"Findings need verification?"}
    H -->|No| I["Write findings.json, report.md and optional unclear.md"]
    H -->|Yes| J["Write findings/report and verify.json queue"]
    J --> K["Separate human verifier updates section records"]
    K --> L["Second build validates verdicts and refreshes report"]
    B -->|list, section, item| M["Print applicable checklist guidance"]
```

**Code references:** [CLI dispatch](../../skills/adonisjs-conventions-review/scripts/report.mjs#L1158), [preparation](../../skills/adonisjs-conventions-review/scripts/report.mjs#L477), [record validation and output build](../../skills/adonisjs-conventions-review/scripts/report.mjs#L786), [skill procedure](../../skills/adonisjs-conventions-review/SKILL.md)
