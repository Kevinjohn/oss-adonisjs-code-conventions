---
name: skill-find-implicit-state
description: Read-only audit that finds implicit state machines and hidden state across a repository, folder, feature, or diff — flag clusters, coupled nullable columns, scattered transition sites, stranded or impossible states, module-level mutable state, cookie/cache/session keys, and React useState/useRef clusters. Uses prepare.mjs to pre-index code and migration schema guards, reconstructs the State & Transition Table for each finding, verifies high/medium findings adversarially, and writes report.md + findings.json. Use when asked for an implicit state review or to find implicit state machines.
---

# Find implicit state

Audit a repository, module, feature or diff for **implicit state**: state machines, lifecycles and
ambient state that exist in behavior and convention without being explicitly modeled in types,
reducers, or transition guards.

This skill is read-only on target source code. It reconstructs the hidden state machine in plain
tables so you can see impossible states, stranded states and scattered transitions at a glance.

## Inputs

| Input | Values | Default |
| --- | --- | --- |
| `target` | A repository, folder or feature name. | The current directory. |
| `diff` | Optional PR, base branch or commit range to scope the review to state touched by a change. | None (whole `target`). |
| `include` | Comma-separated folders normally skipped (`examples`, `tmp`, etc.) to pass via `--include`. | None. |
| `run_id` | Shared run identifier / timestamp (`YYYYMMDDTHHMMSSZ`) used for the output folder so multi-skill runs align. | Current UTC `YYYYMMDDTHHMMSSZ`. |
| `report` | `file` (write `report.md` + `findings.json`) or `inline` (reply only). | `file` for whole repo/folder; `inline` for a single feature or `diff`. |

Take inputs from the request; do not ask for ones that have defaults.

## What counts as implicit state

1. **Flag clusters and coupled nullables**
   Three or more booleans (`isLoading`, `isError`, `hasData`, `isEmpty`) or coupled nullable
   fields/columns (`confirmedAt`, `unverifiedEmail`, `deletedAt`, `password`) whose combinations
   encode lifecycle states while permitting invalid ones.
2. **Scattered transition sites**
   Multiple files mutating the same lifecycle fields independently (DB updates, store writes,
   `session.put`, `setState`) with no central transition guard, allowing illegal or partial
   transitions.
3. **Impossible, stranded or zombie states**
   States reachable via expiry, pruning, retries, cancellation or partial failure that have no
   valid recovery or exit transition.
4. **Ambient and hidden mutable state**
   Module-level `let` variables, `Map`/`Set` caches, private mutable class fields (`#state`),
   request-scoped mutations, or `session`/`cookie`/`cache`/`localStorage` keys that silently alter
   behavior across calls or requests.
5. **UI and async lifecycle clusters**
   Components or hooks coordinating multi-step flows, modals, optimistic updates or in-flight
   requests across 4+ `useState`/`useRef`/`useEffect` primitives instead of an explicit state
   union or reducer.

## Rules

- **Read-only on target source code.** Edit no source code, open no issues, post no comments.
- **Only the top-level agent writes files.** Sub-agents and hostile verifiers are strictly
  read-only and return structured JSON findings; the top-level agent writes `report.md` and
  `findings.json`.
- **Reconstruct the state machine.** Every finding must include a **State & Transition Table**
  showing how states are encoded today, which combinations are invalid or stranded, and where
  transitions happen.
- **Evidence first.** Cite concrete `path:line` locations for every state variable and transition
  site.
- **High signal over volume.** Do not flag ordinary independent configuration flags (such as
  feature toggles or display preferences that are genuinely orthogonal).

## Impact rubric

- `high`: reachable stranded state (permanent lockout/deadlock), illegal state causing data
  corruption or auth bypass, or cross-request state leakage.
- `medium`: reachable invalid combination, stale cached state within a request/session, or
  scattered transitions that drift under retries/edge cases.
- `low`: messy but currently guarded flag cluster or local UI state smell with low blast radius.

## Steps

### 1. Pre-index state signals and schema guards

Run the bundled `scripts/prepare.mjs` from this skill's resolved directory:

```sh
node <skill-dir>/scripts/prepare.mjs --target <target> [--include <dirs>] [--run-id <run_id>] [--out <run-folder>/signals.json]
```

It pre-indexes:

- `schemaGuards`: per-table `.nullable()` columns, `UNIQUE`, foreign-key and `CHECK` constraints
  from migrations and migration stubs
- `stateFieldClusters`: interfaces, types, classes and models with 3+ boolean or nullable fields
- `moduleMutableState`: top-level `let`, `Map` and `Set` bindings in source files
- `classStateFields`: private mutable fields (`#...`, `private ...`)
- `uiStateClusters`: files with 4+ `useState` / `useRef` / `useReducer` calls
- `storageKeys`: `session`, `store`, `cookie`, `cache` and `localStorage`/`sessionStorage` keys
- `lifecycleComparisons`: files repeatedly branching on `status`/`state`/`mode`/`phase`/`step`

### 2. Trace state lifecycles

Follow `summary.recommendedSharding` from `signals.json`:

- `single-agent` (`<= 30` source files): run directly.
- `small-batches` (`31–250` source files): split into 2–3 parallel read-only reviewers by layer.
- `subsystem-sharded` (`> 250` source files): shard by domain subsystem (e.g., auth/account
  lifecycles, background/maintenance/cache state, UI/client flows).

For each lifecycle:

1. List every variable, column and storage key that participates in the state.
2. Trace every writer (creation, update, expiry, pruning, reset, teardown) across files.
3. Trace every reader (branches, guards, selectors, queries) that interprets those fields.
4. Build the **State & Transition Table** and test every row for impossible combinations,
   partial updates, stranded states, or stale in-memory state.

### 3. Hostile verification pass

- **`high` and `medium` findings**: hand candidates to a **fresh read-only verifier** that wrote
  none of them (or run an explicit adversarial check when single-agent). Check `schemaGuards`,
  migrations, validators, transaction locks, middleware guards, and tests to try to *disprove*
  reachability. Keep verified findings (`verdict: "verified"`) and record a 1-line reason for every
  disproved candidate.
- **`low` findings**: receive a quick sanity read by the reviewer and are recorded with
  `verdict: "unverified-low"` (they do not require a hostile verifier pass).

### 4. Write the report and `findings.json`

When `report` is `file`, the **top-level agent** writes inside:

`<target repo root>/.implicit-state/<run_id>/`

1. Ensure `.implicit-state/.gitignore` contains `*`.
2. Write `findings.json` using the shared schema (`run_id`, `skill: "skill-find-implicit-state"`,
   `target`, `commit`, `findings: [{ fingerprint, impact, verdict, bucket: "finding",
   lens_or_category, title, primary_location, locations, summary }]`, `disproved`).
3. Write `report.md` structured as:
   - **Header**: target, commit, `run_id`, `diff` (if any), date.
   - **Summary table**: one row per discovered implicit state machine / hidden state, with category,
     impact, verdict, and primary files.
   - **Findings**: ordered by impact (`high` first), each with **Category**, **Impact**,
     **Verdict**, **State variables & locations**, **What emerges**, **State & Transition Table**,
     **Failure scenario**, and **Why it is not caught**.
   - **Disproved during verification**: compact 1-line bullets for notable candidates ruled out in
     Step 3.

In your final reply, give the `report.md` and `findings.json` paths (if written), counts by impact,
and a concise summary of the top findings. Do not edit code unless asked.
