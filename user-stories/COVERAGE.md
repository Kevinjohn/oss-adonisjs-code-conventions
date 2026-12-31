# Capability coverage

Existing stories retain their identifiers and paths. New marks a newly documented action.
Status describes availability under the conditions in the story.

| Story | Action | Access | Status | Catalogue |
| --- | --- | --- | --- | --- |
| [US-CHECK-01](conventions/US-CHECK-01-run-convention-check.md) | Run deterministic convention checks | Application or package author; repository maintainer | Current | Existing |
| [US-CHECK-02](conventions/US-CHECK-02-record-departure.md) | Record a repository-specific departure | Application or package author; repository maintainer | Current | Existing |
| [US-CHECK-03](conventions/US-CHECK-03-check-terminology.md) | Check terminology and configure the local dictionary | Application or package author; repository maintainer | Current | Existing |
| [US-CHECK-04](conventions/US-CHECK-04-verify-fleet.md) | Verify a repository or the suite | Repository maintainer | Current | Existing |
| [US-CHECK-05](conventions/US-CHECK-05-verify-release.md) | Verify a release candidate | Repository maintainer | Current | Existing |
| [US-CHECK-06](conventions/US-CHECK-06-authorize-release.md) | Authorize a verified archive for publication | Repository maintainer | Current | New |
| [US-CHECK-07](conventions/US-CHECK-07-reconcile-publication.md) | Check the published release set | Repository maintainer | Current | New |
| [US-GUIDE-01](conventions/US-GUIDE-01-review-a-change.md) | Review a change with the checklist and workflow | Application or package author; reviewer | Current | Existing |
| [US-REVIEW-01](review-tools/US-REVIEW-01-produce-conventions-review.md) | Prepare, conduct and report a conventions review | Reviewer | Current | Existing |
| [US-AUDIT-01](review-tools/US-AUDIT-01-inspect-emergent-properties.md) | Prepare an emergent-properties inspection | Reviewer | Current | Existing |
| [US-AUDIT-02](review-tools/US-AUDIT-02-inspect-implicit-state.md) | Prepare an implicit-state inspection | Reviewer | Current | Existing |
| [US-AUDIT-03](review-tools/US-AUDIT-03-inspect-negative-space.md) | Prepare a negative-space inspection | Reviewer | Current | Existing |
| [US-MAINT-01](maintenance/US-MAINT-01-validate-changed-files.md) | Validate changed repository files before a full run | Repository maintainer | Current | Existing |

## Inventory dispositions

| Capability source | Disposition |
| --- | --- |
| README, workflow, AdonisJS checklist and cookbook | US-GUIDE-01; checklist scope includes relevant tiered/manual procedures, with script-covered items delegated to the deterministic checks. |
| `check-conventions` executable, JSON output and departure links | US-CHECK-01 and US-CHECK-02. |
| `check-terminology` executable and `terminology.config.json` options | US-CHECK-03. |
| Fleet inventory, verification commands, packed files and shared workflows | US-CHECK-04. |
| Candidate selection and local evidence | US-CHECK-05. |
| Manual readiness and transfer to the package workflow | US-CHECK-06. |
| Published tags, archive digests and version index | US-CHECK-07. |
| Review skill's input contract, preparation, reviewer records, verification, report build and outputs | US-REVIEW-01; human review and local Git access are explicit handoffs/conditions. |
| Emergent-properties preparation and skill procedure | US-AUDIT-01; preparation output feeds a human review. |
| Implicit-state preparation and skill procedure | US-AUDIT-02; preparation output feeds a human state-lifecycle trace. |
| Negative-space preparation and skill procedure | US-AUDIT-03; preparation output feeds a human diff and omission review. |
| `check:changed` workflow and its mapped native checks | US-MAINT-01; source/config changes select the full repository test suite in full mode, while static mode runs changed tests and skips suite expansion. |
