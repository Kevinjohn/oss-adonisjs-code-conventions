---
name: skill-find-negative-space
description: Read-only PR and diff audit that looks for negative space — what is missing from a change rather than what is wrong with the changed lines. Finds unupdated callers, sibling paths still on the old pattern, forgotten migrations/indexes/caches/docs, stale doc anchors, incomplete removals, asymmetric lifecycles, and tests mocking away the changed boundary. Uses prepare.mjs for diff/PR resolution, triage (docs-only/small/full), and outside-diff indexing, verifies omissions adversarially, and writes report.md + findings.json. Use when reviewing a pull request, branch diff, or uncommitted changes before merge.
---

# Find negative space

Review a pull request, branch diff or working-tree change for **negative space**: everything that
*should* have changed alongside the diff and did not.

Standard reviews read the changed lines. This skill reads the changed lines only to understand the
intent, then searches *outside* the diff for what was left behind, missed or left inconsistent.

This skill is read-only on target source code. It reports concrete, verified omissions and never
edits code.

## Inputs

| Input | Values | Default |
| --- | --- | --- |
| `diff` | A PR number/URL, base branch (`main`), commit range (`A..B`), or `working-tree`. | Tracked uncommitted changes if present; otherwise current branch against its base branch (or latest commit/merge). |
| `target` | Repository root or subfolder. | The current directory. |
| `include` | Comma-separated folders normally skipped (`examples`, `tmp`, etc.) to pass via `--include`. | None. |
| `run_id` | Shared run identifier / timestamp (`YYYYMMDDTHHMMSSZ`) used for the output folder so multi-skill runs align. | Current UTC `YYYYMMDDTHHMMSSZ`. |
| `report` | `inline` (reply only) or `file` (write `report.md` + `findings.json`). | `inline` |

Take inputs from the request; do not ask for ones that have defaults.

## What to look for outside the diff

1. **Unupdated callers and consumers**
   Changed function signatures, return shapes, error types, route URLs, query parameters, event or
   queue payloads, storage keys or environment variables where other callers, frontend code,
   scripts, seeds or docs still assume the old contract.
2. **Sibling inconsistency**
   A bug fix, guard, validation rule, authorization/tenancy check or error mapping applied to one
   endpoint, component, model or handler while a sibling path sharing the *exact same* invariant or
   bug was left on the old behavior.
3. **Incomplete removals and residue**
   A workflow, flag, column, route, export or type was retired or replaced, but dead helpers,
   orphaned types, stale storage keys, old translations, docs or tests for the removed path remain.
4. **Missing companion artifacts**
   - Schema or migration changed without matching model, validator, seed, factory or test updates
     (or vice versa).
   - New query filter or sort without an index where table size warrants one.
   - New route or action without matching auth, authorization, rate-limiting or CSRF/origin guards.
   - New environment variable without `.env.example`, schema validation or deployment docs.
   - New backend error code or status without matching client handling.
   - Documentation drift: stale `path#Lnn` anchors, guides contradicting updated contracts, missing
     flags or `CHANGELOG.md` entries.
5. **Asymmetric lifecycles**
   One side of a pair was updated without its partner: create/delete, open/close, subscribe/unsubscribe,
   serialize/deserialize, cache write/invalidation, lock/release, or forward migration/rollback.
6. **Test blind spots**
   Behavior changed while existing tests still pass only because they mock the changed boundary, or
   the diff introduces a new branch/failure mode with no test at the real boundary.

## Not a finding

To keep PR reviews fast and high-signal, do **not** report:

- Missing README or doc updates for internal refactors, private helpers or non-breaking internals.
- Sibling files that merely live in the same folder without sharing the exact same contract, bug or
  invariant as the diff.
- Pre-existing unrelated debt that the diff did not cause, widen or contradict.
- Style nits, speculative future-proofing, or generic "consider adding more tests" comments without
  naming a specific untested boundary or failure mode introduced by the diff.

Cap **Worth confirming** to at most **5** highest-signal items.

## Impact rubric

Assign every finding an `impact` so cross-repo rollups stay consistent:

- `high`: broken caller/contract, missing security/auth/tenancy guard on a sibling path, or
  missing migration/invalidation that will break production.
- `medium`: plausible sibling inconsistency, stale documented contract, or untested new failure
  boundary.
- `low`: minor doc anchor drift, leftover dead helper, or non-critical residue.

## Rules

- **Read-only on target source code.** Change no code, post no PR comments, open no issues.
- **Only the top-level agent writes files.** Sub-agents and hostile verifiers are strictly
  read-only and return structured JSON findings; the top-level agent writes `report.md` and
  `findings.json`.
- **Anchor every finding to the diff.** Every finding must link a specific change in the diff
  (`path:line`) to a specific untouched location (`path:line`) or concrete missing artifact.
- **Read the untouched file before reporting.** Never flag a grep hit without reading surrounding
  context.
- **No filler.** If the diff is clean and self-contained, say so in two lines and stop.

## Steps

### 1. Capture, triage and pre-index the diff

Run the bundled `scripts/prepare.mjs` from this skill's resolved directory:

```sh
node <skill-dir>/scripts/prepare.mjs --target <target> [--diff <diff>] [--include <dirs>] [--run-id <run_id>] [--out <run-folder>/signals.json]
```

It resolves the diff (including GitHub PR numbers/URLs via `gh`, ignoring untracked files),
classifies `triage` (`docs-only`, `small`, or `full`), extracts changed symbols and doc signals
(`path#Lnn` anchors, `brokenAnchors`, backticked identifiers/error codes), runs `git grep` for
outside-diff code and doc references, lists untouched sibling files, and checks added environment
keys against all `.env.example` files in the repo.

If `empty` is `true`, stop for `inline` mode (or write an empty `findings.json` with `findings: []`
and a brief `report.md` when `report` is `file`). Inspect the full patch and scale depth to `triage`:

- **`docs-only`**: verify `docSignals.brokenAnchors`, check that referenced symbols/flags/error
  codes match current code, and check sibling docs/guides for contradicting wording.
- **`small`**: verify the `prepare.mjs` outside-diff hits and sibling list, plus targeted searches
  for any changed payload fields, route literals or short helper names not indexed by `prepare.mjs`.
- **`full`**: use `prepare.mjs` as your starting map and run the full six-category sweep.

### 2. Extract change intents

From the diff, list the concrete things that changed:

- Contracts or shapes modified (types, routes, payloads, events, DB columns, env vars)
- Guards, fixes or patterns introduced in one place
- Features, flags, fields or paths removed or renamed
- Lifecycle operations added or altered

### 3. Search the negative space

For each change intent, search *outside* the changed lines across the applicable categories using
`signals.json` plus targeted `git grep` passes.

### 4. Hostile verification pass

- **All `likely-missed` candidates (any impact) and all `high`/`medium` `worth-confirming`
  candidates**: hand candidates to a **fresh read-only verifier** that wrote none of them (or run
  an explicit adversarial check when single-agent). Open each untouched file in full and try to
  *disprove* the omission against middleware, base classes, shared wrappers, defaults, DB
  constraints or intentional departures. Mark kept items `verdict: "verified"` and drop disproved
  ones into **Checked and clear**.
- **`low` `worth-confirming` candidates**: receive a quick sanity read and are marked
  `verdict: "unverified-low"`.

### 5. Report and `findings.json`

Group findings (both `verified` and `unverified-low`) into two buckets:

- **Likely missed (check before merge)** (`bucket: "likely-missed"`): concrete broken contracts,
  inconsistent security or correctness fixes, missing invalidations/migrations, or unupdated callers.
- **Worth confirming** (`bucket: "worth-confirming"`, max 5): plausible sibling inconsistencies,
  leftover residue, or doc/companion drift where intent could go either way.

For each finding, include **Category**, **Impact**, **Verdict**, **Triggered by** (`path:line` in
diff), **Untouched / missing** (`path:line` outside diff or absent artifact), and **Why it matters**.
Close with **Checked and clear** (up to 5 one-liners) for plausible omissions disproved in Step 4.

When `report` is `file`, the **top-level agent** writes inside:

`<target repo root>/.negative-space/<run_id>/`

1. Ensure `.negative-space/.gitignore` contains `*`.
2. Write `findings.json` using the shared schema (`run_id`, `skill: "skill-find-negative-space"`,
   `target`, `commit`, `findings: [{ fingerprint, impact, verdict, bucket, lens_or_category, title,
   primary_location, locations, summary }]`, `disproved`).
3. Write `report.md`.
