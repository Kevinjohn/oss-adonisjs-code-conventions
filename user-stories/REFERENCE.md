# Catalogue reference

## Catalogue baseline

Reviewed [source `a5a51dd517a784e50002d1e79b6e3931f4198fa3`](https://github.com/Kevinjohn/oss-adonisjs-code-conventions/tree/a5a51dd517a784e50002d1e79b6e3931f4198fa3)
includes checklist Draft 26, the fleet verifier and the release workflows. The previous
catalogue used `554861898a5778f2f2e5a14a2b099059a1d9aa76` and reconciled the changed-file
runner separately at `aadd528361983e8172627767556d665c7523cce2`.

## People and access

The repository does not enforce user accounts or roles. Access here means the person's practical
responsibility and the files or tools they can use:

| Role | Meaning in this catalogue |
| --- | --- |
| Application or package author | Maintains an AdonisJS application/package and applies the checklist, scripts or review skills to it. |
| Repository maintainer | Maintains this conventions repository, its checklist, terminology dictionary, scripts and skills. |
| Reviewer | Reads the scoped change and produces or verifies checklist results; may use the bundled review skill. |

The scripts need Node.js 24.11.1 or later. The target repository must be available locally. Review
preparation uses Git. Emergent-properties and implicit-state preparation use Git metadata when
available and otherwise walk the target tree; negative-space preparation requires Git and its PR
number/URL mode uses `gh`. None of the preparation scripts changes target source; their output
options write the requested signal or report data.

## Shared behavior and handoffs

- `check-conventions` reads the checklist and `checks.json`, scans detected AdonisJS application
  and package roots, and applies configured departures. A printed finding is a checklist result,
  not a severity judgment. `--json` changes the output format. With no detected roots there may be
  no findings, so a clean exit is not proof of full compliance.
- `check-terminology` reads the shared enforced terminology table and, when configured, a local
  dictionary. `terminology.config.json` controls dictionary path, text roots, allowed paths,
  per-file terms and allowed phrases. An explicit path list replaces the default tracked-file list
  and may include existing untracked files.
- Mechanical checks establish only what their scripts inspect. Human checklist review owns the
  remaining item judgments, issue interpretation and decisions about unclear cases.
- The review skill's `report prepare` runs supported mechanical checks and snapshots scope with a
  content generation. A changed snapshot archives prior records; `report build` rejects records
  against a stale generation. Reviewers write section records; build validates and creates a
  verification queue when findings need verification. A separate verifier updates those records,
  then build runs again. The skill does not review or fix target code by itself.
- Each audit preparation script emits bounded signals, not findings. The specific skill procedure
  owns human tracing, hostile verification and final report writing.
- `check:changed` compares current tracked worktree contents and untracked non-ignored files with
  the merge base of one Git ref and `HEAD`. Static mode runs changed tests but never expands to the
  full suite. Full mode selects `pnpm test` for source/config changes and the named-file test script
  for test-only changes. It counts native TAP totals minus skipped and todo cases; its test-only
  preload is activated by a scoped runner environment flag so Node's empty-file wrapper does not
  count as an executed test. Ordinary test runs leave the preload inactive. This repository has no
  configured formatter, lint, type-check or docs build, so the runner reports those steps as skips.
  SIGINT/SIGTERM interrupts active child checks, retires the owned tree and stops the run with status
  130/143.
- The review and audit skill pages link to the authoritative step-by-step procedures. The catalogue
  describes their entry, source-backed preparation and explicit human handoffs; it does not claim
  that a preparation command completes an audit.

## Source map

| Capability | Guide or specification | Implementation |
| --- | --- | --- |
| Checklist tiers, n/a, departures, unclear cases and review passes | [workflow](../workflow.md), [checklist](../adonisjs/checklist.md), [cookbook](../adonisjs/cookbook.md) | [check-conventions](../scripts/check-conventions.mjs), [checks manifest](../adonisjs/checks.json) |
| Terminology rules and repository config | [terminology](../adonisjs/terminology.md), [README configuration guide](../README.md#departures--repo-specific-rules) | [check-terminology](../scripts/check-terminology.mjs), [terminology config](../terminology.config.json) |
| Structured conventions review | [review skill](../skills/adonisjs-conventions-review/SKILL.md) | [report script](../skills/adonisjs-conventions-review/scripts/report.mjs) |
| Emergent properties | [skill](../skills/skill-find-emergent-properties/SKILL.md), [lens catalog](../house/emergent-properties.md) | [prepare script](../skills/skill-find-emergent-properties/scripts/prepare.mjs) |
| Implicit state | [skill](../skills/skill-find-implicit-state/SKILL.md) | [prepare script](../skills/skill-find-implicit-state/scripts/prepare.mjs) |
| Negative space | [skill](../skills/skill-find-negative-space/SKILL.md) | [prepare script](../skills/skill-find-negative-space/scripts/prepare.mjs) |
| Fleet checks | [Verify the suite](../README.md#verify-the-suite) | [Inventory](../fleet.json), [verifier](../scripts/verify.mjs) |
| Candidate evidence | [Verify a release candidate](../README.md#verify-a-release-candidate) | [Plan and run](../scripts/verify-release.mjs), [readiness](../.github/workflows/release-readiness.yml) |
| Publication and reconciliation | [Publish a verified set](../README.md#publish-a-verified-set) | [Gate](../.github/workflows/release-gate.yml), [authorization and reconciliation](../scripts/release-gate.mjs) |
| Changed-file validation | [README usage](../README.md#quick-usage) | [runner](../scripts/check-changed.mjs), [accounting preload](../scripts/test-file-accounting.mjs), [test scripts](../package.json) |

## Availability terms

| Status | Meaning |
| --- | --- |
| Current | The guide, command or skill is present in this repository under the listed conditions. It does not mean a journey was run. |
| Hidden, Removed, Demo, Operator, Planned | No catalogue entry currently needs these states. Use them only if a future capability has the corresponding availability. |

For source-backed command syntax, see the stories and the linked scripts. For review procedure,
use the linked guide as the authority; the story's flow stops at that human or external-tool
handoff.
