---
name: skill-find-emergent-properties
description: Read-only deep audit of a repository, folder, feature, or high-risk diff for emergent properties — defects and structural risks that live between lines, files, layers, or time (implicit state machines, duplicated sources of truth, implicit contracts, silent failure paths, non-atomic writes, race conditions, unbounded work, authorization gaps, test-to-reality gaps, and more). Reads its lens catalog from house/emergent-properties.md, defaults to the Core lens pack, and verifies high-impact findings adversarially. Use for periodic deep audits, pre-refactor reconnaissance, or deep PR reviews.
---

# Find emergent properties

Audit a repository, module, feature or high-risk diff for **emergent properties**: hidden
structures, contracts and failure modes that do not live on any single line of code, but arise when
lines, files, layers or time interact.

This skill is read-only. It surfaces verified evidence and concrete extracted shapes (state tables,
crash sequences, conflicting sources) so you can decide what to refactor or turn into an explicit
invariant.

## Source of truth

The lens catalog lives in `house/emergent-properties.md`. When this skill is installed via a
symbolic link into a checkout of `oss-adonisjs-code-conventions`, resolve its real path with
`realpath` and read `../../house/emergent-properties.md` directly. Never work from memory.

## Inputs

| Input | Values | Default |
| --- | --- | --- |
| `target` | A repository, folder or feature name. | The current directory. |
| `diff` | Optional PR, base branch or commit range. Restricts the audit to emergent properties introduced or touched by the diff. | None (whole `target`). |
| `lenses` | `core`, `all`, a section heading, or specific lens names from `emergent-properties.md`. | `core` |
| `invariant` | Optional domain invariant to test (*"where is this enforced only by convention?"*). | None. |
| `include` | Paths normally skipped (generated code, examples, docs) to include explicitly. | None. |
| `report` | `file` (write `report.md`) or `inline` (reply only). | `file` for `core` or `all`; `inline` for 1–2 lenses or a `diff`. |

Take inputs from the request; do not ask for ones that have defaults.

Ignore `node_modules`, `dist`, `build`, `coverage`, `.git`, lockfiles and generated output unless
explicitly named in `include`.

## Rules

- **Read-only on the target.** Edit no source code, open no issues, post no comments. Only write
  inside the run folder when `report` is `file`.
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

1. Resolve this skill's directory with `realpath` and read `../../house/emergent-properties.md`.
2. Resolve `lenses`:
   - `core`: only the lenses marked *(Core)* in `emergent-properties.md`.
   - `all`: every lens in `emergent-properties.md`.
   - Specific names or section heading: only those lenses.
   - Add the custom `invariant` pass if provided.
3. Resolve `target` (and `diff` if given) and note the current commit (`git rev-parse --short HEAD`
   if in a git repository).

### 2. Map the target and extract mechanical signals

Run the bundled `scripts/prepare.mjs` from this skill's resolved directory:

```sh
node <skill-dir>/scripts/prepare.mjs --target <target>
```

(Pass `--out <run-folder>/signals.json` when writing a file report.) The script pre-computes
objective leads — source/test counts, recommended sharding, import-graph gravity wells, git
co-change clusters, boolean flag clusters, non-rethrowing `catch` blocks, `await`-in-loop sites,
unbounded `Promise.all(...map(...))`, queries without `.limit()`, bare `Date.now()` / `new Date()`
calls, and capability gates — so lenses start from a map instead of blindly grepping.

Use `signals.json` alongside a quick structural pass over entry points, persistence and boundaries.
When `diff` is set, read the full patch and map only the subsystems the diff touches.

### 3. Run the lenses

Keep each pass narrow enough to stay sharp:

- When running as a top-level agent on a target with more than ~30 source files and the environment
  supports parallel sub-agents, group lenses into small batches of **2–3 related lenses per
  read-only reviewer** and run them in parallel. Do not overload one agent with 6+ lenses.
- When running single-agent (no sub-agents available, or already inside a child agent) on a large
  repo, prefer one section per pass unless `core` or `all` was explicitly requested.
- For 1–3 lenses or a small `diff`, run directly.
- If `invariant` was given, run a dedicated pass asking: *"Show every place in scope where this
  invariant is enforced only by convention, not by code."*

Rate each candidate finding using this impact rubric (do not hedge everything to `medium`):

- `high`: data corruption, security or tenancy leak, permanent user lockout, silent contract
  breakage on a documented path, or a production outage at realistic scale.
- `medium`: real defect, drift or scaling cliff under non-default configuration or specific
  lifecycle sequences.
- `low`: narrow corner case, degraded diagnostics, or latent maintenance trap.

For every candidate finding, capture:

- `lens`: lens name from `emergent-properties.md` (or `Custom invariant`)
- `impact`: `high`, `medium` or `low`
- `locations`: list of `path:line` references
- `what_emerges`: 1–2 plain sentences naming the hidden structure or interaction
- `shape`: concise table, state list or step sequence proving the property
- `scenario`: a concrete failure, drift or scaling scenario
- `why_uncaught`: why types, constraints, middleware or tests do not catch it today

### 4. Hostile verification pass

Do not rely on the reviewer that found an issue to rubber-stamp its own work.

For every `high` impact finding (and any `medium` finding that claims a missing guard or constraint):

- When the environment supports sub-agents, hand the candidate findings to a **fresh read-only
  verifier** that wrote none of them. Its only job is to try to *disprove* each finding: read the
  cited files in full, check middleware, callers, database migrations/constraints, types and tests,
  and state whether the gap actually exists.
- When running single-agent, perform the same adversarial check explicitly: search for a
  counter-example that disproves each finding before keeping it.

Drop every disproved or unreachable finding, keeping a 1-line note of what was disproved and why
for the report's verification trail. Deduplicate findings that describe the same underlying issue
under two lenses (keep the most fitting lens).

### 5. Write the report

When `report` is `file`, write to:

`<target repo root>/.emergent-properties/<UTC time as YYYYMMDDTHHMMSSZ>/report.md`

Write `.emergent-properties/.gitignore` containing `*` so audit output is never committed.

Structure `report.md` (and inline output) as:

1. **Header**: target, commit, `diff` (if any), lenses run, date.
2. **Summary table**: one row per lens run, with finding counts (`high` / `medium` / `low`) or
   `None found`.
3. **Findings**: grouped by lens (skipping empty lenses), ordered by impact (`high` first). Each
   finding has a short title, `impact`, `locations`, **What emerges**, **Shape**, **Scenario**, and
   **Why it is not caught**.
4. **Clean lenses**: for each lens with `None found`, one line naming the key files or boundaries
   inspected.
5. **Disproved during verification**: compact bullet list (one line each) of notable candidates
   ruled out during Step 4 and why they are safe, so future reviewers do not re-investigate them.

In your final reply, give the report path (if written), the counts by impact, and a brief summary
of the top 3–5 highest-impact findings. Do not edit code unless asked.
