# US-CHECK-04 — Verify a repository or the suite

As a maintainer, I want to check package changes and shared rules against actual checkouts
so that I can resolve drift before a release.

**Status** Current

**Access** A maintainer with trusted checkouts, Node 24.11.1 or later, pnpm, Git and tar

**Entry** `pnpm verify <checkout>` or `pnpm verify:all [parent-directory]`

**Documentation** [Verify the suite](../../README.md#verify-the-suite)

**Source** [Verification CLI](../../scripts/verify.mjs)

**Coverage** [CLI tests](../../scripts/verify.test.mjs)

## Acceptance criteria

- A single checkout uses its inventory profile. A suite run checks every listed checkout
  and compares suite dependencies with published versions in the index.
- Package builds and temporary archives expose missing public files even when they exist in source.
- The report identifies failures by repository and rule. An incomplete or failing run exits nonzero.
- A maintainer can correct the checkout and rerun locally before asking for review.

## User flow

```mermaid
flowchart TD
    A["Install locked dependencies"] --> B["Run verification"]
    B --> C{"All requested repositories passed?"}
    C -->|No| D["Correct the named checkout or finding"]
    D --> B
    C -->|Yes| E["Continue with the applicable package tests and review"]
```

## Code flow

```mermaid
flowchart TD
    A["CLI selects inventory profiles"] --> B["Read manifests and run applicable rules"]
    B --> C{"Package?"}
    C -->|Yes| D["Build, pack and inspect the archive"]
    C -->|No| E["Report findings"]
    D --> E
    E --> F["Return aggregate status"]
```
