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
it by linking here from its `AGENTS.md` and keeping only its own departures and domain vocabulary.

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
because this repository does not configure those tools. Node.js 22 or later is required. The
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
