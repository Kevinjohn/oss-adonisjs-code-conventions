# AdonisJS Code Conventions

Shared standards for AdonisJS 7 applications and packages:

- Coding conventions and tiered review checklists
- Shared terminology rules
- Deterministic lint scripts (`check-conventions`, `check-terminology`)
- A read-only agent review skill

Style guides that live only in prose drift quickly, and repeating the same review comments across a
dozen repositories wastes time for both humans and coding agents. This repository holds the single
source of truth — split into items checked automatically by scripts (`check-conventions`,
`check-terminology`) and items reviewed by humans or the bundled review skill. A repository adopts
it through CI and local checks, keeping only its own departures and domain vocabulary.

## What is here

| Area | Files | Purpose |
| --- | --- | --- |
| Workflow | [workflow.md](workflow.md) | Review tiers (`law`, `rule`, `guideline`), departures and the two-pass review |
| House standards | [house/principles.md](house/principles.md), [house/single-responsibility.md](house/single-responsibility.md), [house/code-quality.md](house/code-quality.md), [house/code-standards.md](house/code-standards.md), [house/emergent-properties.md](house/emergent-properties.md) | Design principles, file boundaries, defect patterns, naming, TSDoc and emergent-property lenses |
| AdonisJS checklist | [adonisjs/checklist.md](adonisjs/checklist.md), [adonisjs/cookbook.md](adonisjs/cookbook.md), [adonisjs/checks.json](adonisjs/checks.json) | Tiered AdonisJS checks, rationale/recipes and how each item is enforced |
| Terminology | [adonisjs/terminology.md](adonisjs/terminology.md) | One word per concept, framework vocabulary and rejected synonyms |
| Tooling | `scripts/check-conventions.mjs`, `scripts/check-terminology.mjs`, `scripts/check-changed.mjs`, [skills/adonisjs-conventions-review](skills/adonisjs-conventions-review/SKILL.md), [skills/skill-find-emergent-properties](skills/skill-find-emergent-properties/SKILL.md), [skills/skill-find-implicit-state](skills/skill-find-implicit-state/SKILL.md), [skills/skill-find-negative-space](skills/skill-find-negative-space/SKILL.md) | Deterministic tree/text checks, changed-file validation and read-only agent review skills |

## User stories

The [user-story catalogue](user-stories/README.md) maps maintainer, author and reviewer actions to
the current guides, command-line tools and review-skill handoffs.

## Verify the suite

Use Node 24.11.1 or later, pnpm 11.29.1, Git and tar. Clone the repositories listed in [fleet.json](fleet.json)
under one parent directory, using their GitHub names. Install each package's locked dependencies
with `pnpm install --frozen-lockfile` in its checkout. Single-repository checks only need that
checkout and Code Conventions.

Run these commands from the Code Conventions root.

```sh
pnpm verify ../oss-adonisjs-account-kit
pnpm verify:all
pnpm verify:all /path/to/another/parent
```

Only verify trusted checkouts. Package verification runs their build scripts, writes the usual
build output and packs a temporary archive. It checks the compiled entry points, type declarations,
commands and stub paths against the archive, then removes the temporary files. It does not publish.
The existing package tests, database jobs, consumer tests and starter browser runs remain separate.

The fleet command reads the version index and compares package references in the package and
starter manifests with the indexed releases. It checks every configured repository even after a
failure. A missing checkout, bad configuration, unsuccessful build or open finding makes the
command exit nonzero. Correct the named file or checkout and rerun the command. The existing
[numbered departures](#departures--repo-specific-rules) apply to checklist items.

The verifier checks package identity, dependencies, scripts and documented commands. Its checks
for shared test doubles cover recognisable inline copies of existing helpers. Reviewers still
assess whether a fake models the right behaviour and whether the prose describes the product.

### Maintaining the inventory and CI

Add a profile to `fleet.json` when a package joins the suite. Record its repository, package name,
supported databases and whether it ships Ace commands. Add the published version to the index
and update the inventory test. Keep release numbers out of the inventory. The starter profile
lists the application roots including the downloadable template.

[The reusable workflow](.github/workflows/verify.yml) checks out the caller and loads the verifier
from the same commit as the workflow. Call it from a read-only job using
`Kevinjohn/oss-adonisjs-code-conventions/.github/workflows/verify.yml@<commit-sha>`.
Update that pin when adopting new rules. [Fleet CI](.github/workflows/fleet.yml) tests the
proposed verifier against every repository. For coordinated changes, open the companion pull
requests against main from identically named branches in the suite repositories. A pull request
from this repository selects those open companions by exact commit and uses main elsewhere.
Rerun the fleet job when a companion changes. Fork pull requests, updates to main, Monday runs
and manual dispatches always use sibling main branches. The job logs each checkout revision.

## Verify a release candidate

Run from a clean, committed Code Conventions checkout with the [fleet](fleet.json) as sibling
Git checkouts. Use Node 24.11.1 or later, pnpm 11.29.1, Git, tar and PostgreSQL 16 tools on PATH. The
command starts a temporary local database on a free loopback port. Install the starter
browser dependencies first or add `--install-browsers`. Use only trusted revisions because
the checks execute package scripts.

```sh
pnpm verify:release --candidate account-kit --output ../account-kit-evidence
```

Repeat `--candidate` for coordinated releases or supply a comma-separated list. A package
name, repository name or short repository slug selects a release. Use `--root <directory>`
to change the parent directory and repeat `--revision <repository>=<40-character-commit>`
to select locally available commits. Other revisions default to HEAD. For a version advance, the verifier checks unchanged
packages against their published manifests. Missing baseline tags are fetched from GitHub
only into disposable checkouts. Run the verifier at
the selected Code Conventions commit. Changes outside Git commits are excluded.

1. Prepare the version bumps and dated changelog entries. Update suite dependency URLs and
   peer ranges in the proposed consumers. Include every package whose version will advance.
   Keep the published version index unchanged until publication. To check a proposed index
   separately, pass `--proposed-index <README.md>`.
2. Inspect the proposed versions and the commits in the result. The runner checks pins before
   introducing local overrides. It builds every fleet package in dependency order in disposable
   checkouts and packs each once. The same archives feed the applicable package checks,
   floor and latest consumer profiles, and the five Starter Examples targets.
3. A successful run creates a new directory containing `report.json`, the archives and
   `proposed-README.md`. The report records the input commits, before and proposed versions,
   SHA-256 digests and target results. An unchanged indexed version is useful for testing
   the baseline but cannot authorize publishing that package. Failures exit nonzero.

### Publish a verified set

1. Run [Release readiness](.github/workflows/release-readiness.yml) manually on main.
   Supply the candidate slugs. For a consumer that needs unpublished pins, first review the
   proposed change in its own repository. Enter each trusted companion as
   `repository=PR-number@full-commit` in the comma-separated **proposals** input.
   The workflow checks the exact head of an open, non-draft, same-repository PR targeting
   main. It records the base revision too. The publisher itself must be on main.
2. Wait for success. The workflow attests the evidence bundle's build provenance and publishes
   it to the public `release-evidence` pre-release on Code Conventions — no cross-repository
   secret or personal access token is needed on package repositories. Start each package's
   existing release workflow manually on main with the numeric **readiness_run** ID. A local
   report cannot authorize publication.
3. Publish dependencies first. The [read-only gate](.github/workflows/release-gate.yml)
   downloads the public bundle, verifies its GitHub build provenance attestation against the
   exact `release-readiness.yml` run on main, and checks revisions, dependencies, checks and
   archive hashes. The writer checks the archive again before creating a tag. If a companion
   changes or merges, run readiness again before dispatching the next release. Previously
   published dependencies in the release set must match the verified tags and assets.
4. After all selected packages are published, reconcile the version index using the proposed
   README. Download the matching evidence artifact, extract it and run
   `pnpm verify:published <evidence-directory>` with an authenticated GitHub CLI.
   It checks the remote tags, uploaded asset digests and current index, and exits nonzero
   on drift. Starter Examples is released after the packages, so the index may list a newer
   published version of it than the evidence. The command never edits the index, creates tags or publishes releases.

## Quick usage

Run the deterministic checks from the root of any AdonisJS application or package:

```sh
node /path/to/oss-adonisjs-code-conventions/scripts/check-conventions.mjs
node /path/to/oss-adonisjs-code-conventions/scripts/check-terminology.mjs
```

From a checkout of this repository, validate its changes against the merge base with `origin/main`:

```sh
PNPM_CONFIG_LOCKFILE=false pnpm check:changed [--static] [base]
```

The optional `base` is one Git ref and defaults to `origin/main`. Full mode runs the repository test
suite for source or configuration changes, or just changed test files for test-only changes. Static
mode runs changed tests and skips full-suite expansion. Both modes check JavaScript/JSON syntax and
Git whitespace. Formatter, lint, type-check and documentation-build steps print explicit skips
because this repository does not configure those tools. Node.js 24.11.1 or later is required. The
runner reports native test counts after excluding skipped and todo cases; a scoped preload keeps
empty test files from appearing as executed tests. The command-local lockfile setting prevents this
package-manager invocation from creating a lockfile. SIGINT or SIGTERM retires the active child
tree, stops remaining checks and exits with status 130 or 143, respectively.

Install the read-only review skill for your coding agent by symlinking it from a local checkout
(`git pull` keeps the skill and checklist in sync):

```sh
ln -s "$(pwd)/skills/adonisjs-conventions-review" ~/.agents/skills/adonisjs-conventions-review
```

Then ask your agent: *"review `app/controllers` against the AdonisJS conventions, code only, sections
applications/controllers and applications/validators"*. The skill writes `findings.json` and
`report.md` without modifying code.

## Departures & repo-specific rules

When a repository intentionally departs from an item (or is mid-migration), declare a
`conventions.config.json` at its root pointing to numbered entries in `DECISIONS.md`:

```json
{
  "departures": {
    "file": "DECISIONS.md",
    "heading": "Framework departures",
    "entries": [
      { "entry": 28, "item": "TOOL-2" },
      { "entry": 25, "item": "CTL-4", "path": "app/controllers/" }
    ]
  }
}
```

- Entries must exist once under the configured heading; `law` departures must be marked **Aligning**
  and reference an issue.
- Stale links that match no finding fail the check, so departures cannot outlive the code they
  excuse.
- Each repository keeps only its own departures list, product dictionary (in the format at the end
  of [adonisjs/terminology.md](adonisjs/terminology.md)) and local commands.

## Checks & status

Run `pnpm test` in this repository for the full check and skill test suite. `pnpm check:changed`
provides the per-change and batch validation path. The AdonisJS checklist carries item IDs and
tiers; pages under `house/` remain prose.
