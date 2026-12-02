---
name: skill-find-negative-space
description: Read-only PR and diff audit that looks for negative space — what is missing from a change rather than what is wrong with the changed lines. Finds unupdated callers, sibling paths still on the old pattern, forgotten migrations/indexes/caches/docs, incomplete removals, asymmetric lifecycles, and tests mocking away the changed boundary. Scales depth to diff size and verifies omissions adversarially to stay low-noise. Use when reviewing a pull request, branch diff, or uncommitted changes before merge.
---

# Find negative space

Review a pull request, branch diff or working-tree change for **negative space**: everything that
*should* have changed alongside the diff and did not.

Standard reviews read the changed lines. This skill reads the changed lines only to understand the
intent, then searches *outside* the diff for what was left behind, missed or left inconsistent.

This skill is read-only. It reports concrete, verified omissions and never edits code.

## Inputs

| Input | Values | Default |
| --- | --- | --- |
| `diff` | A PR number/URL, base branch (`main`), commit range (`A..B`), or `working-tree`. | Uncommitted working-tree changes if present; otherwise current branch against its base branch. |
| `target` | Repository root or subfolder. | The current directory. |
| `report` | `inline` (reply only) or `file` (also write `report.md`). | `inline` |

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

## Rules

- **Read-only on the target.** Change no code, post no PR comments, open no issues.
- **Anchor every finding to the diff.** Every finding must link a specific change in the diff
  (`path:line`) to a specific untouched location (`path:line`) or concrete missing artifact.
- **Read the untouched file before reporting.** Never flag a grep hit without reading surrounding
  context. Confirm the untouched code is genuinely out of sync.
- **No filler.** If the diff is clean and self-contained, say so in two lines and stop.

## Steps

### 1. Capture, triage and pre-index the diff

Run the bundled `scripts/prepare.mjs` from this skill's resolved directory:

```sh
node <skill-dir>/scripts/prepare.mjs --target <target> [--diff <diff>]
```

It resolves the diff, classifies triage (`small` vs `full`), extracts changed symbols, runs
`git grep` for every outside-diff code and doc reference, lists untouched sibling files in changed
directories, and checks added environment keys against `.env.example`.

If `empty` is `true`, stop and say so. Inspect the full patch (`git diff ...` or `gh pr diff`) and
scale depth to `triage`:

- **Small / local diff** (copy tweak, private helper refactor, single-file bug fix with no contract,
  schema, auth or deletion change): verify the `prepare.mjs` hits and sibling list only.
- **Contract, schema, auth, lifecycle or deletion diff**: use `prepare.mjs` as your starting map
  and run the full six-category sweep.

### 2. Extract change intents

From the diff, list the concrete things that changed:

- Contracts or shapes modified (types, routes, payloads, events, DB columns, env vars)
- Guards, fixes or patterns introduced in one place
- Features, flags, fields or paths removed or renamed
- Lifecycle operations added or altered

### 3. Search the negative space

For each change intent, search *outside* the changed lines across the applicable categories:

- References and consumers of changed symbols, strings, keys, routes and events.
- Sibling files in the same layer that share the same invariant or pattern.
- Companion files (migrations, models, validators, factories, seeds, `.env.example`, docs, tests).
- Paired lifecycle operations (invalidation, cleanup, rollback, delete).

### 4. Hostile verification pass

For every candidate finding — especially every **Likely missed** item — try to *disprove* it before
reporting:

- Open the untouched file and read the relevant function or block in full.
- Check whether middleware, a base class, a shared wrapper, a default, a database constraint or an
  intentional departure already covers it.
- When running on a large PR with sub-agents available, use a fresh read-only verifier that wrote
  none of the candidates to perform this check.

Drop every disproved or speculative item.

### 5. Report

Group verified findings into two buckets:

- **Likely missed (check before merge)**: concrete broken contracts, inconsistent security or
  correctness fixes, missing invalidations/migrations, or unupdated callers.
- **Worth confirming** *(max 5)*: plausible sibling inconsistencies, leftover residue, or missing
  companion artifacts where intent could go either way.

For each finding, include:

- **Category**: one of the six categories above
- **Triggered by**: `path:line` in the diff (what changed)
- **Untouched / missing**: `path:line` outside the diff, or the absent file/check
- **Why it matters**: 1–2 concrete sentences

Optionally close with a short **Checked and clear** list (at most 5 one-liners) naming any
plausible omissions disproved during Step 4 so reviewers do not re-check them.

If `report` is `file`, also write the report to:

`<target repo root>/.negative-space/<UTC time as YYYYMMDDTHHMMSSZ>/report.md`

and ensure `.negative-space/.gitignore` contains `*`.
