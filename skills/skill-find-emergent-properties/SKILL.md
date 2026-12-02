---
name: skill-find-emergent-properties
description: Read-only deep audit of a repository, folder, feature, or high-risk diff for emergent properties — defects and structural risks that live between lines, files, layers, or time (implicit state machines, duplicated sources of truth, implicit contracts, silent failure paths, non-atomic writes, race conditions, unbounded work, authorization gaps, test-to-reality gaps, and more). Reads its lens catalog from house/emergent-properties.md, pre-indexes signals with prepare.mjs, defaults to the Core lens pack, verifies high/medium findings adversarially, and writes report.md + findings.json. Use for periodic deep audits, pre-refactor reconnaissance, or deep PR reviews.
---

# Find emergent properties

Audit a repository, module, feature or high-risk diff for **emergent properties**: hidden
structures, contracts and failure modes that do not live on any single line of code, but arise when
lines, files, layers or time interact.

This skill is read-only on target source code. It surfaces verified evidence and concrete extracted
shapes (state tables, crash sequences, conflicting sources) so you can decide what to refactor or
turn into an explicit invariant.

## Source of truth

The lens catalog lives in `house/emergent-properties.md`. Resolve this skill's directory with
`realpath` and check:

1. `../../house/emergent-properties.md` (when symlinked into a checkout of
   `oss-adonisjs-code-conventions`)
2. `./emergent-properties.md` (if bundled beside this skill)

If neither file exists, **stop and fail loudly**, reporting the exact paths tried. Never work from
memory.

## Inputs

| Input | Values | Default |
| --- | --- | --- |
| `target` | A repository, folder or feature name. | The current directory. |
| `diff` | Optional PR, base branch or commit range. Restricts the audit to emergent properties introduced or touched by the diff. | None (whole `target`). |
| `lenses` | `core`, `all`, a section heading, or specific lens names from `emergent-properties.md`. | `core` |
| `invariant` | Optional domain invariant to test (*"where is this enforced only by convention?"*). | None. |
| `include` | Comma-separated folders normally skipped (`examples`, `tmp`, etc.) to pass via `--include`. | None. |
| `run_id` | Shared run identifier / timestamp (`YYYYMMDDTHHMMSSZ`) used for the output folder so multi-skill runs align. | Current UTC `YYYYMMDDTHHMMSSZ`. |
| `report` | `file` (write `report.md` + `findings.json`) or `inline` (reply only). | `file` for `core` or `all`; `inline` for 1–2 lenses or a `diff`. |

Take inputs from the request; do not ask for ones that have defaults.

When running this skill alongside `skill-find-implicit-state` on the same target, skip the
`Implicit state machines and flag clusters` lens to avoid duplicate work (or deduplicate by
`fingerprint` during rollup).

## Rules

- **Read-only on target source code.** Edit no source code, open no issues, post no comments.
- **Only the top-level agent writes files.** Sub-agents and hostile verifiers are strictly
  read-only and return structured JSON findings; the top-level agent writes `report.md` and
  `findings.json`.
- **Emergent, not stylistic.** Skip single-line lint issues, formatting, naming taste or generic
  best-practice advice. Every finding must describe a cross-cutting interaction, hidden contract or
  latent failure mode.
- **Show the shape.** Do not write code patches, but include a concise extracted artifact that
  proves the emergent property is real — for example, a state/transition table, a conflicting
  sources table, a step-by-step crash sequence, or a call/trigger chain.
- **Evidence first.** Every finding cites concrete `path:line` locations (typically two or more
  places, or a code path paired with an unguarded boundary) and states why the invariant is not
  already enforced by types, database constraints, middleware or tests.
- **High signal over volume.** Never pad a lens to look thorough. If a lens finds nothing real in
  scope, record `None found` and move on.

## Steps

### 1. Load the catalog and fix scope

1. Resolve this skill's directory with `realpath` and load `emergent-properties.md` (fail loudly
   with paths tried if missing).
2. Resolve `lenses`:
   - `core`: only the lenses marked *(Core)* in `emergent-properties.md`.
   - `all`: every lens in `emergent-properties.md`.
   - Specific names or section heading: only those lenses.
   - Add the custom `invariant` pass if provided.
3. Resolve `target`, `diff` (if given), `include`, and `run_id`, and note the current commit
   (`git rev-parse --short HEAD` if in a git repository).

### 2. Map the target and extract mechanical signals

Run the bundled `scripts/prepare.mjs` from this skill's resolved directory:

```sh
node <skill-dir>/scripts/prepare.mjs --target <target> [--include <dirs>] [--run-id <run_id>] [--out <run-folder>/signals.json]
```

The script pre-computes objective leads — source/test counts, 3-tier sharding recommendation,
import-graph gravity wells, merge-aware git co-change clusters, boolean flag clusters,
non-rethrowing `catch` blocks, `await`-in-loop sites, unbounded `Promise.all(...map(...))`,
unbounded queries/deletes/updates, bare `Date.now()` / `new Date()` calls, and capability gates —
so lenses start from a map instead of blindly grepping.

Use `signals.json` alongside a quick structural pass over entry points, persistence and boundaries.
When `diff` is set, read the full patch and map only the subsystems the diff touches.

### 3. Run the lenses

Follow `summary.recommendedSharding` from `signals.json`:

- `single-agent` (`<= 30` source files): run directly.
- `small-batches` (`31–250` source files): fan out parallel read-only reviewers of **2–3 related
  lenses each**.
- `subsystem-sharded` (`> 250` source files): shard by subsystem first (e.g., backend/domain,
  persistence/jobs, frontend/client) and run 2–3 lenses per read-only reviewer.

When running single-agent (no sub-agents available, or already inside a child agent) on a large
repo, prefer one section per pass unless `core` or `all` was explicitly requested.

Rate each candidate finding using this impact rubric (do not hedge everything to `medium`):

- `high`: data corruption, security or tenancy leak, permanent user lockout, silent contract
  breakage on a documented path, or a production outage at realistic scale.
- `medium`: real defect, drift or scaling cliff under non-default configuration or specific
  lifecycle sequences.
- `low`: narrow corner case, degraded diagnostics, or latent maintenance trap.

For every candidate finding, capture:

- `fingerprint`: `<primary_path>:<primary_line>:<short-defect-class>` (for cross-skill dedupe)
- `lens`: lens name from `emergent-properties.md` (or `Custom invariant`)
- `impact`: `high`, `medium` or `low`
- `primary_location`: primary `path:line`
- `locations`: list of `path:line` references
- `what_emerges`: 1–2 plain sentences naming the hidden structure or interaction
- `shape`: concise table, state list or step sequence proving the property
- `scenario`: a concrete failure, drift or scaling scenario
- `why_uncaught`: why types, constraints, middleware or tests do not catch it today

### 4. Hostile verification pass

Do not rely on the reviewer that found an issue to rubber-stamp its own work.

- **`high` and `medium` findings**: hand candidate findings to a **fresh read-only verifier** that
  wrote none of them (or perform an explicit adversarial pass when single-agent). Its only job is
  to try to *disprove* each finding by reading the cited files, middleware, callers, migrations,
  types and tests in full, returning verified findings (`verdict: "verified"`), downgrades, and a
  1-line reason for every disproved candidate.
- **`low` findings**: receive a quick sanity read by the reviewer and are recorded with
  `verdict: "unverified-low"` (they do not require a hostile verifier pass).

Drop every disproved or unreachable finding and deduplicate findings sharing a root cause.

### 5. Write the report and `findings.json`

When `report` is `file`, the **top-level agent** writes inside:

`<target repo root>/.emergent-properties/<run_id>/`

1. Ensure `.emergent-properties/.gitignore` contains `*`.
2. Write `findings.json` using the shared schema:
   ```json
   {
     "run_id": "<run_id>",
     "skill": "skill-find-emergent-properties",
     "target": "<abs-path>",
     "commit": "<short-sha>",
     "findings": [
       {
         "fingerprint": "src/foo.ts:42:unbounded-delete",
         "impact": "medium",
         "verdict": "verified",
         "bucket": "finding",
         "lens_or_category": "Unbounded work",
         "title": "...",
         "primary_location": "src/foo.ts:42",
         "locations": ["src/foo.ts:42"],
         "summary": "..."
       }
     ],
     "disproved": [{ "title": "...", "primary_location": "src/bar.ts:10", "reason": "..." }]
   }
   ```
3. Write `report.md` structured as:
   - **Header**: target, commit, `run_id`, `diff` (if any), lenses run, date.
   - **Summary table**: one row per lens run, with finding counts (`high` / `medium` / `low`) or
     `None found`.
   - **Findings**: grouped by lens (skipping empty lenses), ordered by impact (`high` first), with
     `impact`, `verdict`, `locations`, **What emerges**, **Shape**, **Scenario**, and **Why it is
     not caught**.
   - **Clean lenses**: one line per `None found` lens naming the key files or boundaries inspected.
   - **Disproved during verification**: compact 1-line bullets of candidates ruled out in Step 4.

In your final reply, give the `report.md` and `findings.json` paths (if written), counts by impact,
and a brief summary of the top 3–5 highest-impact findings. Do not edit code unless asked.
