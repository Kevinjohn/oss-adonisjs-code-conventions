# US-CHECK-05 — Verify a release candidate

As a maintainer, I want to test exact archives so that I can identify which versions are ready for a publication review.

**Status:** Current
**Access:** Trusted sibling checkouts, Node 24.11.1 or later, pnpm 11.29.1, Git, tar and PostgreSQL 16 tools
**Entry:** `pnpm verify:release --candidate <package>`
**Documentation:** [Release guide](../../README.md#verify-a-release-candidate)
**Source:** [Release runner](../../scripts/verify-release.mjs)
**Coverage:** [Plan](../../scripts/verify-release-plan.test.mjs), [candidates](../../scripts/verify-release-candidates.test.mjs), [matrix](../../scripts/verify-release-matrix.test.mjs).

## Acceptance criteria

- Select at least one package by name, repository or short slug. Repeat `--candidate` or use commas.
  `--root` defaults to the parent directory. Repeated `--revision repository=commit` overrides
  local HEADs with full commit IDs. Commit verifier changes first. Other uncommitted edits are excluded.
- Provide browsers or use `--install-browsers`. The wrapper starts a temporary local database.
  Check a proposed index with `--proposed-index <README.md>` or let the runner derive it.
- A failed plan, compatibility check or report validation exits nonzero. Correct the inputs and rerun.
  On success `--output` names a new directory, by default `release-evidence-<uuid>` under the root.
  Inspect `report.json`, the archives and `proposed-README.md`.
- An unchanged version only exercises the baseline. Publication requires a separate
  [readiness run and package workflow](US-CHECK-06-authorize-release.md#code-flow).

## User flow

```mermaid
flowchart TD
    A["Choose committed versions"] --> B["Run the local checks"]
    B -->|Failed| C["Correct pins, changelogs or failed targets"]
    C --> A
    B -->|Passed| D{"Version advances?"}
    D -->|No| E["Keep baseline results only"]
    D -->|Yes| F["Review the proposed index and tested archives"]
```

## Code flow

```mermaid
flowchart TD
    A["verifyRelease resolves revisions and uses withCheckouts"] --> B["planCandidates, proposedIndex, checkPublishedPins and checkChangelog"]
    B --> C["verify checks the fleet against proposed versions"]
    C --> D["prepareArchives builds and packs in dependency order"]
    D --> E["installStarters then runMatrix for packages, consumers and starters"]
    E --> F["validateReport checks targets and digests before renameSync publishes the local directory"]
    B -->|Invalid| G["Abort with a nonzero exit"]
    C -->|Findings| G
    D -->|Build failure| G
    E -->|Failed target| G
    F -->|Invalid evidence| G
```

**Code references:** [Database lifecycle](../../scripts/with-release-postgres.sh), [full run](../../scripts/verify-release.mjs), [revisions](../../scripts/release-plan.mjs), [archives](../../scripts/release-candidates.mjs), [targets](../../scripts/release-matrix.mjs), [report](../../scripts/release-report.mjs).
