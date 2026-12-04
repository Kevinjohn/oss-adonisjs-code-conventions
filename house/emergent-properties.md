# Emergent properties

Some of the most expensive defects do not live on any single line of code. They emerge across lines,
files, layers or time: state machines encoded only in booleans, contracts enforced only by
convention, or operations that behave fine at ten items and fail at ten thousand.

Each lens below is a targeted audit pass you can run against a feature, module or diff — by hand or
with [skill-find-emergent-properties](../skills/skill-find-emergent-properties/SKILL.md). Lenses
marked **Core** form the default audit pack; **Extended** lenses are opt-in for deeper periodic
sweeps.

For what is *missing* around a specific pull request or diff rather than what emerges from the code
itself, use [skill-find-negative-space](../skills/skill-find-negative-space/SKILL.md).

## State, structure and contracts

- **Implicit state machines and flag clusters** *(Core)* — *"Find all implicit state machines and impossible boolean flag combinations in [scope]."*
  Workflows, lifecycles or UI modes governed by scattered flags (`isLoading`, `isError`, `hasData`),
  nullable fields or `if` chains instead of an explicit state representation and legal transitions.
- **Duplicated sources of truth** *(Core)* — *"Find all duplicated sources of truth in [scope]."*
  State stored, cached or derived in more than one place (database and local state, server and
  client validation, derived flags alongside raw fields) that can silently drift out of sync.
- **Implicit contracts and naked primitives** *(Core)* — *"Find all implicit contracts and naked primitives in [scope] that are not enforced by types or tests."*
  Magic strings, queue payload shapes, URL and query-parameter conventions, environment variables,
  unitless numbers (milliseconds versus seconds, cents versus dollars, ratios versus percentages)
  and interchangeable ID strings from different tables.
- **Temporal coupling** *(Extended)* — *"Find all temporal coupling in [scope]."*
  Functions, hooks or services that only work when called in an undocumented order (for example,
  setup before query or authentication before load).
- **Vocabulary drift** *(Extended)* — *"Find all vocabulary drift in [scope]."*
  Places where one concept goes by multiple names across layers, or where the same name means
  different things in different files.

## Failure modes, concurrency and side effects

- **Silent failure paths and error fidelity** *(Core)* — *"Find all silent failure paths and trace error fidelity from throw to user in [scope]."*
  Swallowed errors, fire-and-forget promises, broad `catch` blocks, fallback defaults (`?? []`,
  `|| 0`) masking real failures, raw database or stack errors leaking across trust boundaries, or
  actionable `4xx` errors flattened into `500` or generic messages.
- **Non-atomic writes and race conditions** *(Core)* — *"Find all non-atomic multi-step writes, check-then-act (TOCTOU) bugs and race conditions in [scope]."*
  Operations where a crash, timeout or retry halfway through leaves the database, cache or external
  service half-updated; non-transactional read-modify-write queries; stale closures; double-submit
  paths; and out-of-order async responses overwriting newer state.
- **Time, timezone and ordering assumptions** *(Extended)* — *"Find all hidden time, timezone and ordering assumptions in [scope]."*
  Local-versus-UTC leaks, `Date.now()` embedded in business logic, DST edges and code that assumes
  webhooks, events or jobs arrive in order and at most once.
- **Action at a distance and feedback loops** *(Extended)* — *"Find all action at a distance and potential feedback loops in [scope]."*
  Innocent-looking calls that silently mutate distant state (model hooks, middleware mutating shared
  objects, in-place argument mutation, global singletons, event emitters triggering secondary
  writes) and cascading or re-entrant triggers such as retry storms or effect loops.

## Scale, boundaries and lifecycles

- **Unbounded work** *(Core)* — *"Find everything in [scope] that works for 10 items and breaks at 10,000."*
  Unbounded `Promise.all` fan-outs, missing pagination, uncapped in-memory caches, N+1 queries and
  accidental full-table loads.
- **Authorization and tenancy gaps** *(Core)* — *"Find all default-open or inconsistent authorization or tenancy checks in [scope]."*
  Places where permission or workspace scoping is enforced in most paths and omitted in one.
- **Resource and lifecycle leaks** *(Extended)* — *"Find everything in [scope] that is opened, subscribed, locked or allocated, and check every exit path for cleanup."*
  Dangling event listeners, uncancelled abort controllers, orphaned timers, locks that stay held on
  throw and in-flight requests resolving after teardown.
- **Single-instance assumptions and one-way doors** *(Extended)* — *"Find all single-instance assumptions and one-way doors in [scope]."*
  In-memory caches, rate limiters, local filesystem writes, in-process queues or interval timers
  that break once more than one process runs, plus destructive actions, irreversible migrations or
  persisted formats that cannot be rolled back cleanly.

## Architecture and test blind spots

- **Gravity wells and shotgun-surgery magnets** *(Extended)* — *"Find the gravity wells and shotgun-surgery magnets in [scope]."*
  Accidental hub files that pull unrelated domains together, and single business concepts smeared
  across many unrelated files where changing one rule routinely misses a caller.
- **Leaky abstractions and zombie code** *(Extended)* — *"Find all leaky abstractions, zombie code and impossible branches in [scope]."*
  Wrappers that secretly require callers to know internal transaction scope, pagination, caching or
  error types, alongside dead feature flags, unreachable branches and retired scaffolding.
- **Test-to-reality gaps** *(Core)* — *"Find where the tests for [scope] mock away the exact thing most likely to break in production."*
  Mocks that encode the same faulty assumption as the implementation, giving green tests without
  proving the real boundary.

## Inventing a pass

To check any domain-specific invariant — *"only one job runs per tenant"*, *"totals never go
negative"*, *"nothing outlives the request"* — ask:

> *"Show me every place in [scope] where this invariant is enforced only by convention, not by code."*

Run these passes against a stated scope (a module, feature or pull request). Findings are inputs to
design and review, not automatic licence for unrelated cleanup.
