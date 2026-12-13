# US-CHECK-05 — Verify a release candidate

As a maintainer I want to identify the exact package bytes that passed compatibility
checks so I can publish them deliberately and confirm the index afterwards.

**Status** Current

**Access** Maintainer with trusted checkouts and manual workflow access

**Entry** `pnpm verify:release --candidate <package>`

**Documentation** [Verify a release candidate](../../README.md#verify-a-release-candidate)

**Source** [Release CLI](../../scripts/verify-release.mjs) and [gate](../../scripts/release-gate.mjs)

**Coverage** [Planning](../../scripts/verify-release-plan.test.mjs),
[matrix](../../scripts/verify-release-matrix.test.mjs) and
[publication fixtures](../../scripts/verify-release-gate.test.mjs)

## Acceptance criteria

- Select immutable revisions. Detect incompatible pins before installing local archives.
- Require complete package and starter results with archive digests. Keep the source checkouts unchanged.
- Refuse a missing, failed or stale readiness run and a substituted archive.
- Verify actual tags, asset digests and the version index after manual publication.

## User flow

```mermaid
flowchart TD
    A[Choose the release set] --> B[Verify locally]
    B --> C[Dispatch readiness on main]
    C --> D{Evidence matches?}
    D -->|No| A
    D -->|Yes| E[Authorize the package release]
    E --> F[Reconcile published versions]
```

## Code flow

```mermaid
flowchart TD
    A[Resolve commits and pins] --> B[Build and inspect archives]
    B --> C[Run consumers and starter targets]
    C --> D[Validate and retain the report]
    D --> E[Compare the selected archive and live revisions]
    E --> F[Transfer verified bytes to the package workflow]
```
