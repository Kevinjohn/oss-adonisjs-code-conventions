# US-GUIDE-01 — Review a change with the checklist and workflow

As an author or reviewer, I want to apply the checklist's scope, mechanical checks and tier rules so
that each applicable item receives a reasoned result before a pull request review is complete.

**Status:** Current
**Access:** Application/package author and reviewer with the changed files and target repository available.
**Entry:** Begin at the [checklist usage section](../../adonisjs/checklist.md#how-to-use-it); use [workflow](../../workflow.md) for all review decisions.
**Documentation:** [Checklist](../../adonisjs/checklist.md), [workflow](../../workflow.md), [cookbook](../../adonisjs/cookbook.md)
**Source:** [Checklist](../../adonisjs/checklist.md#how-to-use-it), [workflow procedure](../../workflow.md#how-to-review-with-it)

## Acceptance criteria

- Define scope as the changed lines or named repository folders. Apply section 1 to every change,
  then the application or package sections whose “When” condition matches. For a separate frontend
  package, apply only the vocabulary, lint/format/TypeScript and frontend API client sections.
- Run each applicable section's mechanical commands before human review, including lint and
  `check-conventions`; these decide the manifest items marked mechanical, which reviewers do not
  repeat.
- Record the checklist draft used. Paste its summary block into the pull request description when
  the review is complete. A failure outside the diff is out of scope and gets an issue.
- Record pass, n/a with a reason, or rule departure where allowed; a law or rule failure blocks the
  pull request. A finding identifies item ID, path and line, and the failing checklist sentence.
- A guideline does not block; the reviewer notes it once and the author answers once with a fix or
  a reason. A reason that should stand is recorded as a departure.
- Complete one first pass across applicable items and one second pass for first-pass findings and
  corrected lines. A remaining law or rule failure requires a new review, not a third pass.
- When wording does not decide a case, record an unclear question with the items read and continue;
  do not invent a rule during the review or require a code fix for that question.

## User flow

```mermaid
flowchart TD
    A["Author or reviewer defines diff or folder scope"] --> B["Run applicable lint and mechanical convention checks"]
    B --> C["Read each checklist section whose When condition matches"]
    C --> D{"Item result?"}
    D -->|Pass, valid n/a or departure| E["Record result and evidence"]
    D -->|Fail| F["Record item, path, line and exact requirement"]
    D -->|Unclear wording| G["Record question and cited items for later decision"]
    E --> H{"First pass complete?"}
    F --> H
    G --> H
    H -->|No| C
    H -->|Yes, findings exist| I{"Finding tier?"}
    I -->|Law or rule| J["Author fixes finding; reviewer performs one second pass"]
    I -->|Guideline| K["Reviewer notes once; author fixes or answers once"]
    H -->|Yes, no findings| L{"Any law or rule fails?"}
    J --> M{"Any law or rule still fails?"}
    K --> M
    M -->|Yes| N["Fix and request a new review from the first pass"]
    M -->|No| O["Finish review; paste checklist summary into pull request"]
    L -->|Yes| N
    L -->|No| O
```

## Code flow

Scope: this is a documented human review procedure. `check-conventions` and the target lint
command decide their mechanical checks. Reviewers make remaining item judgments and authors own
corrections; this guide does not execute or submit a review.

```mermaid
flowchart TD
    A["Author/reviewer selects changed lines or folder scope"] --> B["Run lint and check-conventions"]
    B --> C["Read checklist, checks.json and workflow.md"]
    C --> D["Human reviewer records each applicable item and evidence"]
    D --> E{"First pass findings or unclear cases?"}
    E -->|Findings| F{"Tier of finding?"}
    E -->|Unclear only| G["Record questions for later decision; no code fix required"]
    E -->|Neither| H["Human reviewer completes the pull request summary"]
    F -->|Law or rule| I["Author fixes; reviewer checks finding and changed lines once"]
    F -->|Guideline| J["Reviewer notes once; author fixes or answers once"]
    I --> K{"Law or rule still fails?"}
    J --> K
    K -->|Yes| L["Request a new review; restart at first pass"]
    K -->|No| H
    G --> H
```

**Code references:** [Checklist scope and steps](../../adonisjs/checklist.md#how-to-use-it), [review procedure](../../workflow.md#how-to-review-with-it), [mechanical manifest](../../adonisjs/checks.json)
