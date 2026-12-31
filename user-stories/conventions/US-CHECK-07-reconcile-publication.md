# US-CHECK-07 — Check the published release set

As a maintainer, I want to compare published packages with the evidence so that I can catch an incorrect tag, asset or version listing.

**Status:** Current
**Access:** Maintainer with authenticated GitHub CLI access and the extracted evidence directory
**Entry:** `pnpm verify:published <evidence-directory>`
**Documentation:** [Release guide](../../README.md#publish-a-verified-set)
**Source:** [Reconciliation command](../../scripts/release-gate.mjs)
**Coverage:** [Release gate fixtures](../../scripts/verify-release-gate.test.mjs).

## Acceptance criteria

- After publication, update the version index separately using the proposed README. Supply the
  matching directory with `report.json` and the archives. The check reads remote state without changing it.
- For each selected archive the version tag must resolve to the recorded commit. The non-draft
  release must contain an uploaded asset of the expected name and SHA-256 digest.
- The live index must match the proposal. A newer Starter Examples entry is accepted only when
  its matching release exists and is no longer a draft.
- Missing or invalid evidence and publication mismatches exit nonzero. Inspect the reported errors,
  correct publication or index data separately and rerun the check.

## User flow

```mermaid
flowchart TD
    A["Extract matching evidence and check publication"] --> B{"Tags, assets and index agree?"}
    B -->|No| C["Investigate the named discrepancies before rerunning"]
    C --> A
    B -->|Yes| D["Confirm the release set"]
```

## Code flow

```mermaid
flowchart TD
    A["gate reads report.json and calls validateReport"] -->|Invalid| B["Exit nonzero"]
    A -->|Valid| C["reconcile reads the main index with readIndex"]
    C --> D["verifyPublished checks each selected tag and release asset"]
    D --> E["Compare proposed entries and verify any newer starter release"]
    E -->|Collected errors| B
    E -->|No errors| F["Print the matching result"]
```

**Code references:** [Command mapping](../../package.json), [report validation](../../scripts/release-report.mjs), [reconcile and verifyPublished](../../scripts/release-gate.mjs), [index parser](../../scripts/fleet.mjs).
