# US-CHECK-06 — Authorize a verified archive for publication

As a maintainer, I want to pass a verified archive to the package workflow so that the publisher receives the exact bytes that passed readiness.

**Status:** Current
**Access:** Maintainer with manual workflow access on main
**Entry:** Dispatch Release readiness, then the package release with `readiness_run`
**Documentation:** [Release guide](../../README.md#publish-a-verified-set)
**Source:** [Readiness workflow](../../.github/workflows/release-readiness.yml), [reusable gate](../../.github/workflows/release-gate.yml)
**Coverage:** [Release gate fixtures](../../scripts/verify-release-gate.test.mjs).

## Acceptance criteria

- Enter candidate slugs on main. Optional `proposals` are comma-separated `repository=PR-number@full-commit`
  entries for open, non-draft companion changes in the same repository targeting main. The publisher must be on main.
- Use the numeric ID of a successful run. Publish dependencies first. A local report cannot authorize this step.
- Changed revisions, invalid provenance, missing checks, a substituted archive or a mismatched
  published dependency stop the handoff. Resolve the cause and repeat readiness when inputs change.
- The package workflow receives the verified candidate and its digest. It owns the write.
  [Check published results separately](US-CHECK-07-reconcile-publication.md).

## User flow

```mermaid
flowchart TD
    A["Dispatch readiness on main"] --> B{"All targets and evidence succeeded?"}
    B -->|No| C["Fix inputs or failed checks"]
    C --> A
    B -->|Yes| D["Dispatch the package release with the run ID"]
    D -->|Refused| C
    D -->|Approved| E["Continue in the package release workflow"]
```

## Code flow

```mermaid
flowchart TD
    A["Release readiness prepares archives, runs shards and finalizes results"] --> B["Pack, attest and upload the evidence bundle"]
    B --> C["Manual package dispatch calls release-gate with readiness_run"]
    C --> D["fetch verifies provenance, then authorize mode calls validateReport"]
    D --> E["authorize checks candidate, proposals, source, graph, pins and published dependencies"]
    D -->|Invalid| F["Stop before transferring the archive"]
    E -->|Mismatch| F
    E -->|Accepted| G["Copy archive and upload verified-candidate to the calling workflow"]
```

**Code references:** [Readiness](../../.github/workflows/release-readiness.yml), [shards](../../scripts/verify-release.mjs), [evidence](../../scripts/release-evidence.mjs), [proposals](../../scripts/release-proposals.mjs), [authorization](../../scripts/release-gate.mjs), [handoff to the publisher](../../.github/workflows/release-gate.yml).
