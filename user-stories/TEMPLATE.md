# User-story template

Copy the story structure below and replace every example with evidence from repository guides,
commands, configuration and source. Keep a single meaningful action per story.

## Story example

````markdown
# US-AREA-NN — Action title

As a [real role], I want to [action] so that [useful outcome].

**Status:** [Current / Hidden / Removed / Demo / Operator / Planned; explain conditions]
**Access:** [Actual role and relevant prerequisites]
**Entry:** [Screen, command and exact control or flag]
**Documentation:** [Relevant guide](relative/path/to/guide.md)
**Source:** [Entry implementation](relative/path/to/source)
**Coverage:** [Useful test link, optional](relative/path/to/test)

## Acceptance criteria

| Input | Control | Required/default/conditions |
| --- | --- | --- |
| [Exact label or argument] | [Control, CLI flag or configuration key] | [Required/optional, default, limits, options, visibility] |

- [Observable success result.]
- [Relevant refusal, failure, cancellation or recovery.]

## User flow

```mermaid
flowchart TD
    A["Start the action"] --> B["Provide input"]
    B --> C{"Accepted?"}
    C -->|No| D["See the error and correct or retry"]
    C -->|Yes| E["See the result"]
```

## Code flow

Scope: [Whole path or named boundary; state a human/external handoff.]

```mermaid
flowchart TD
    A["Actual entry point"] --> B["Actual handler"]
    B --> C["Actual operation"]
    C --> D{"Outcome?"}
    D -->|Failure| E["Actual error result"]
    D -->|Success| F["Actual output or persisted effect"]
```

**Code references:** [Entry](relative/path/to/source), [Handler](relative/path/to/handler)
````

## Actions without fields

Replace the field table with the actual controls and observable results. For a CLI action, document
all supported flags or positional inputs, defaults, output destination and exit behavior. For a
review action, show where the human or external tool takes over.

## Writing and maintenance rules

- Give each independently useful action one stable ID. Do not make a story for every checklist item,
  flag, helper or internal validation step.
- Use actual roles, labels, arguments, defaults, limits, conditional behavior and results. An edit or
  repeated action includes values carried forward where applicable.
- Link repeated technical contracts to one repository guide and keep action-specific outcomes in
  the story. Do not duplicate the authoritative policy.
- Every story has both a plain-language User flow and an implementation Code flow. Name real
  symbols in the Code flow and link the files supporting the trace.
- Include meaningful failure, refusal, cancellation and recovery. Trace producers as well as
  consumers; a rendered branch or an output file alone does not establish a complete journey.
- Name a human, hosted service or external runner handoff. Do not claim that code performs work owned
  by that next step.
- Keep index, coverage and gaps aligned with story IDs, actions and status. Retain prior IDs and
  paths unless retirement is authorized.
- “New” in coverage means newly documented, not newly implemented.
- Current means available under stated conditions, not tested. Report runtime checks separately.

## Availability

| Status | Meaning |
| --- | --- |
| Current | Exposed subject to stated roles, configuration and conditions. |
| Hidden | Implementation remains but its ordinary entry or trigger is unavailable. |
| Removed | Historical capability has no current entry. |
| Demo | Available only in a specified demo context. |
| Operator | Work outside an ordinary user interface, such as installation or recovery. |
| Planned | An agreed target without an ordinary implemented journey. |

Read status together with Access and Entry. A configuration condition is not evidence that a feature
was removed. Keep unavailable or intended user flows labeled and show retained support in the Code
flow without implying execution.

## Diagram and verification conventions

- The User flow names what a person does and observes; keep source symbols out of it.
- The Code flow traces the real caller through the handler, service/state, persistence and resulting
  interface or response where present. Use the owning path as its scope.
- Put guards before the operation they control. Show meaningful branches, no-op, refusal, failure and
  recovery without making a node for every field or helper.
- Separate local state, durable writes and read-only views. Do not infer server authorization from a
  hidden control.
- Parse every Mermaid diagram and inspect representative rendered layouts. Syntax does not prove
  that the flow matches source or that a user journey was executed.
- Verify local links, headings, IDs, index and coverage together. Record unresolved decision
  mismatches with source evidence in GAPS.md; do not silently change product behavior.
