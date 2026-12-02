---
name: skill-find-implicit-state
description: Read-only audit that finds implicit state machines and hidden state across a repository, folder, feature, or diff — flag clusters, coupled nullable columns, scattered transition sites, stranded or impossible states, module-level mutable state, and React useState/useRef clusters. Uses prepare.mjs to pre-index state signals, reconstructs the actual state/transition table for each finding, and verifies impossible or stranded states adversarially. Use when asked for an implicit state review or to find implicit state machines in a codebase or feature.
---

# Find implicit state

Audit a repository, module, feature or diff for **implicit state**: state machines, lifecycles and
ambient state that exist in behavior and convention without being explicitly modeled in types,
reducers, or transition guards.

This skill is read-only. It reconstructs the hidden state machine in plain tables so you can see
impossible states, stranded states and scattered transitions at a glance.

## Inputs

| Input | Values | Default |
| --- | --- | --- |
| `target` | A repository, folder or feature name. | The current directory. |
| `diff` | Optional PR, base branch or commit range to scope the review to state touched by a change. | None (whole `target`). |
| `include` | Paths normally skipped (generated code, examples, docs) to include explicitly. | None. |
| `report` | `file` (write `report.md`) or `inline` (reply only). | `file` for whole repo/folder; `inline` for a single feature or `diff`. |

Take inputs from the request; do not ask for ones that have defaults.

Ignore `node_modules`, `dist`, `build`, `coverage`, `.git`, lockfiles and generated output unless
explicitly named in `include`.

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
   request-scoped mutations, or `session`/`localStorage` keys that silently alter behavior across
   calls or requests.
5. **UI and async lifecycle clusters**
   Components or hooks coordinating multi-step flows, modals, optimistic updates or in-flight
   requests across 4+ `useState`/`useRef`/`useEffect` primitives instead of an explicit state
   union or reducer.

## Rules

- **Read-only on the target.** Edit no source code, open no issues, post no comments. Only write
  inside the run folder when `report` is `file`.
- **Reconstruct the state machine.** Do not just say "there are 4 booleans here." Every finding
  must include a **State & Transition Table** showing how states are encoded today, which
  combinations are invalid or stranded, and where transitions happen.
- **Evidence first.** Cite concrete `path:line` locations for every state variable and transition
  site.
- **High signal over volume.** Do not flag ordinary independent configuration flags (such as
  feature toggles or display preferences that are genuinely orthogonal). Only report state where
  fields depend on each other, transition over time, or silently affect downstream behavior.

## Impact rubric

- `high`: reachable stranded state (permanent lockout/deadlock), illegal state causing data
  corruption or auth bypass, or cross-request state leakage.
- `medium`: reachable invalid combination, stale cached state within a request/session, or
  scattered transitions that drift under retries/edge cases.
- `low`: messy but currently guarded flag cluster or local UI state smell with low blast radius.

## Steps

### 1. Pre-index state signals

Run the bundled `scripts/prepare.mjs` from this skill's resolved directory:

```sh
node <skill-dir>/scripts/prepare.mjs --target <target>
```

(Pass `--out <run-folder>/signals.json` when writing a file report.) It pre-indexes:

- `stateFieldClusters`: interfaces, types, classes and models with 3+ boolean or nullable fields
- `moduleMutableState`: top-level `let`, `Map` and `Set` bindings in source files
- `classStateFields`: private mutable fields (`#...`, `private ... =`)
- `uiStateClusters`: files with 4+ `useState` / `useRef` calls
- `storageKeys`: `session.put`/`get` and `localStorage`/`sessionStorage` keys
- `lifecycleComparisons`: files repeatedly branching on `status`/`state`/`mode`/`phase`/`step`

### 2. Trace state lifecycles

Starting from `signals.json` (and the patch if `diff` is set), group related state variables into
the actual domain or UI lifecycles they govern. For each lifecycle:

1. List every variable/column/key that participates in the state.
2. Trace every writer (creation, update, expiry, pruning, reset, teardown) across files.
3. Trace every reader (branches, guards, selectors, queries) that interprets those fields.
4. Build the **State & Transition Table** and test every row for:
   - Impossible combinations the types/schema still allow
   - Transitions that update one field and forget a coupled field
   - Reachable states with no valid exit (stranded states)
   - Stale per-request or in-memory state after an underlying mutation

When running on a large target (>30 source files) with sub-agents available, shard by subsystem
(for example: auth/account lifecycles, background/maintenance/cache state, UI/client flows).

### 3. Hostile verification pass

For every `high` and `medium` candidate finding, run an adversarial verification pass (ideally a
fresh read-only verifier that wrote none of the candidates):

- Read all cited files and surrounding callers/middleware/migrations in full.
- Try to *disprove* that the illegal or stranded state is reachable (check DB `CHECK`/`UNIQUE`
  constraints, validators, transaction locks, middleware guards, and existing tests).
- Drop any disproved candidate and record a 1-line note of why it is safe for the report's
  **Disproved during verification** section.

### 4. Write the report

When `report` is `file`, write to:

`<target repo root>/.implicit-state/<UTC time as YYYYMMDDTHHMMSSZ>/report.md`

Write `.implicit-state/.gitignore` containing `*` so audit output is never committed.

Structure `report.md` (and inline output) as:

1. **Header**: target, commit, `diff` (if any), date.
2. **Summary table**: one row per discovered implicit state machine / hidden state, with category,
   impact (`high` / `medium` / `low`), and primary files.
3. **Findings**: ordered by impact (`high` first). Each finding includes:
   - **Category** and **Impact**
   - **State variables & locations** (`path:line` list)
   - **What emerges** (1–2 sentences)
   - **State & Transition Table** (states, current encoding, transitions, invalid/stranded states)
   - **Failure scenario** (concrete sequence)
   - **Why it is not caught** (what types, constraints or tests miss)
4. **Disproved during verification**: compact 1-line bullets for notable candidates ruled out in
   Step 3.

In your final reply, give the report path (if written), counts by impact, and a concise summary of
the top findings. Do not edit code unless asked.
