# US-CHECK-03 — Check terminology and configure the local dictionary

As an application or package author, I want to check repository text against shared and local
terminology rules so that rejected synonyms are reported consistently.

**Status:** Current
**Access:** Anyone with the target checkout and Node.js 24.11.1 or later.
**Entry:** From the target root run `node /path/to/oss-adonisjs-code-conventions/scripts/check-terminology.mjs`; optionally give one or more relative paths.
**Documentation:** [Terminology rules and dictionary format](../../adonisjs/terminology.md), [checked-in configuration example](../../terminology.config.json)
**Source:** [CLI and configuration loader](../../scripts/check-terminology.mjs#L111)
**Coverage:** [Terminology checker tests](../../scripts/check-terminology.test.mjs)

## Acceptance criteria

| Input | Control | Required/default/conditions |
| --- | --- | --- |
| Path arguments | Positional file paths | Optional; if provided, those existing paths are checked, including untracked files. If omitted, `git ls-files` supplies tracked paths. |
| `dictionary` | `terminology.config.json` path | Optional; adds the local dictionary's enforced table to the shared dictionary. |
| `textRoots` | Array of directory prefixes | Optional; with no setting text is read throughout. Root files remain scanned. |
| `allowedPaths` | Array with `path` | Optional; skips matching path names and text. A trailing `/` denotes a prefix. |
| `allowedInFiles` | Array with `path` and `terms` | Optional; skips listed terms only in the named file. |
| `allowedPhrases` | Array with `phrase` | Optional; allows phrases matching the whole-word phrase rules. |

- Shared and local rejected terms are read from the `terminology:enforced` table. A malformed
  dictionary or invalid JSON throws an error; it is not reported as a clean scan.
- The checker reads the keys above; example `reason` text is explanatory and not consumed.
- Text scanning covers supported source, JSON and Markdown files. A rejection prints file and line
  (or path for a rejected filename), then the number of input paths; the process exits 1. No
  matches prints the input-path count and exits 0.
- Correcting an occurrence or narrowing a justified exemption is a maintainer action; the checker
  does not rewrite files.

## User flow

```mermaid
flowchart TD
    A["Author runs the check with optional paths"] --> B["Checker loads shared terms and local config"]
    B --> C{"Config and dictionary parse?"}
    C -->|No| D["Read the error and repair JSON or enforced table"]
    D --> A
    C -->|Yes| E["Scan selected tracked paths or explicit paths"]
    E --> F{"Rejected synonym found?"}
    F -->|Yes| G["Read file and line; correct wording or justified config"]
    G --> A
    F -->|No| H["Read the clean input-path count summary"]
```

## Code flow

Scope: the CLI chooses explicit arguments or tracked files. `loadConfig` reads the shared and
optional local dictionaries, and `createChecker` scans filenames and eligible text. The output
reports evidence; a person edits the target separately.

```mermaid
flowchart TD
    A["main reads process.cwd() and process.argv"] --> B["loadConfig reads terminology.config.json and dictionaries"]
    B --> C{"Parse succeeds?"}
    C -->|No| D["Error propagates; no clean summary"]
    C -->|Yes| E["Choose explicit paths or git ls-files"]
    E --> F["createChecker.findViolations"]
    F --> G{"Messages found?"}
    G -->|Yes| H["Print messages and count; set exit code 1"]
    G -->|No| I["Print clean summary; set exit code 0"]
```

**Code references:** [Configuration and checking](../../scripts/check-terminology.mjs#L111), [CLI output](../../scripts/check-terminology.mjs#L231), [config example](../../terminology.config.json), [terminology tests](../../scripts/check-terminology.test.mjs)
