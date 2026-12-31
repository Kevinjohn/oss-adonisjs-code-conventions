# US-CHECK-04 — Verify a repository or the suite

As a maintainer, I want to check package changes and shared rules against actual checkouts
so that I can resolve drift before a release.

**Status:** Current

**Access:** A maintainer with trusted checkouts, Node 24.11.1 or later, pnpm, Git and tar

**Entry:** `pnpm verify <checkout>` or `pnpm verify:all [parent-directory]`

**Documentation:** [Verify the suite](../../README.md#verify-the-suite)

**Source:** [Verification CLI](../../scripts/verify.mjs)

**Coverage:** [CLI tests](../../scripts/verify.test.mjs)

## Acceptance criteria

- Supply one local checkout to `verify`. For `verify:all`, the parent directory defaults to `..`.
  Install locked dependencies in the trusted packages before running their builds.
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
    A["verify selects identify or index-first fleet order"] --> B["inspect runs checkRepository and terminology"]
    B --> C{"Inventory profile?"}
    C -->|Index| D["readIndex and checkDocs supply findings and indexed versions"]
    C -->|Other| E["checkMetadata, checkDocs and applicable reference checks"]
    E -->|Recognised package root| F["checkArchive builds, packs and inspects a temporary archive"]
    E -->|Starters| G["Check each application manifest and root"]
    E -->|Other or missing package root| H["Report findings or checkout error"]
    D --> H
    F --> H
    G --> H
    H -->|Next profile| B
    H -->|Finished| I["Exit 1 for any failed profile or 0 for a clean run"]
```

**Code references:** [verify and inspect](../../scripts/verify.mjs), [profiles and references](../../scripts/fleet.mjs), [metadata](../../scripts/verify-metadata.mjs), [documentation](../../scripts/verify-docs.mjs), [archive inspection](../../scripts/verify-archive.mjs).
