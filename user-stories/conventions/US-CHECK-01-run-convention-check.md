# US-CHECK-01 — Run deterministic convention checks

As an application or package author, I want to scan my repository with the convention checker so
that mechanical checklist violations and uncovered departures are visible before review.

**Status:** Current
**Access:** Anyone with the target checkout and Node.js 24.11.1 or later; the command reads the current working tree.
**Entry:** From the target repository root, run `node /path/to/oss-adonisjs-code-conventions/scripts/check-conventions.mjs`; add `--json` for JSON output.
**Documentation:** [Quick usage and checks](../../README.md#quick-usage)
**Source:** [CLI entry and `checkRepository`](../../scripts/check-conventions.mjs#L1075)
**Coverage:** [Convention checker tests](../../scripts/check-conventions.test.mjs)

## Acceptance criteria

- The command discovers AdonisJS application roots from `adonisrc.ts` and package roots from a
  `package.json` dependency on `@adonisjs/core`; test fixtures under `tests/` are excluded.
- With no argument, open findings and errors print as text; the root summary includes the count of
  covered findings. With `--json`, the `roots`, `open`, `covered` and `errors` result is printed as
  JSON, including covered finding details.
- A finding not covered by a configured departure, or any configuration error, sets exit code 1;
  a result with neither sets exit code 0.
- A repository with no detected application or package roots can also have no findings; a clean
  exit alone does not establish that the checker found a root or that the whole repository complies.
- The command reports findings and departure links; resolving the code or its departure record is a
  separate author action.

## User flow

```mermaid
flowchart TD
    A["Author runs check from target repository root"] --> B["Checker scans detected application and package roots"]
    B --> C{"Open finding or configuration error?"}
    C -->|Yes| D["Read printed result or JSON and inspect the named source"]
    D --> E["Author fixes the code or repairs a departure link"]
    E --> A
    C -->|No| F["Read the clean summary; continue with human checklist review"]
```

## Code flow

Scope: `check-conventions.mjs` reads the current directory, derives roots from tracked and
untracked non-ignored files, applies `CHECKS` and `readDepartures`, then prints results. It does not
edit the target. Fixing a finding and repeating the command is an author step.

```mermaid
flowchart TD
    A["CLI invocation from process.cwd()"] --> B["checkRepository(process.cwd())"]
    B --> C["readItems and listFiles; discover application/package roots"]
    C --> D["Run CHECKS and readDepartures"]
    D --> E{"open findings or errors?"}
    E -->|Yes| F["Print text or --json result; process.exitCode = 1"]
    E -->|No| G["Print clean summary or JSON; process.exitCode = 0"]
```

**Code references:** [CLI entry](../../scripts/check-conventions.mjs#L1148), [root discovery and results](../../scripts/check-conventions.mjs#L1075), [check tests](../../scripts/check-conventions.test.mjs)
