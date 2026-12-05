# Code quality

- Remove editing residue. Comments describe the code's contract or explain a decision; never
  leave drafting instructions, temporary defect labels or implementation-plan references.
- Make guarantees match execution. Claims such as "atomic", "validated", "retryable" or
  "read-only" must hold across the actual call path and relevant failure cases.
- Remove retired workflows completely within the affected scope. Trace their types, exports,
  consumers, storage keys, URL parameters, tests and documentation. Keep historical structures
  where a current dependency or compatibility requirement needs them.
- Avoid interfaces without behavior. Do not add no-op callbacks, unused resolvers, speculative
  extension points or abstractions without a concrete consumer.
- Trace control flow before adding guards. Avoid checks already guaranteed by an earlier return,
  a trusted producer or the owning layer. Preserve validation at real trust boundaries.
- Preserve failure meaning. Catch expected failures narrowly. Do not turn unexpected exceptions
  into ordinary conflicts, success, empty results or misleading warnings. When distinguishing a
  parse or decode failure from a valid value, throw or use a unique `Symbol` rather than
  overloading `null` or `undefined` as an error sentinel.
- Use a library's documented extension points. Do not smuggle custom properties through
  `RequestInit` or options bags relying on an inner library to forward unknown keys.
- Respect layer boundaries instead of renaming wrappers. When a rule forbids passing an
  outer-layer framework object (such as `HttpContext` or `auth`) into a lower layer, pass only
  the plain value or narrow capability the callee needs rather than re-wrapping the same
  framework objects under a new name.
- Test the claimed boundary. A helper test proves the helper; it does not prove server
  enforcement, authorization or transaction behavior.
- Check that tests distinguish failure from success. Use realistic mocks and assert the intended
  outcome. Ensure a test cannot pass because an unrelated error occurred first.
- Reuse one shared test double per framework boundary. When a repository provides a shared fake in
  `tests/helpers/`, use or extend it rather than constructing inline `as unknown as` stubs in
  individual specs; ad-hoc casts hide interface changes from the type checker and scatter runtime
  failures across unrelated tests.
- Run the repository's full local gate before pushing any code edit. Targeted `--files` runs are
  for inner-loop iteration only, never a final gate: review fixes and follow-up commits that touch
  source code must pass the full local check on the exact commit being pushed, and any targeted run
  must confirm it matched every requested file.
- Stage timing-sensitive behavior explicitly. Use controlled pending responses or barriers to
  test dismissal, identity changes and stale results; avoid arbitrary sleeps.
- Keep documentation tied to the current product. Verify control names, screenshots, captions,
  examples and story ownership against the implemented journey. Preserve explicit target
  requirements where implementation is still tracked as incomplete.
- Measure before optimizing or abstracting. Establish a concrete cost or maintenance problem,
  then choose the smallest change that addresses it.
- Close findings with evidence. Record each finding as fixed, superseded or deliberately retained
  with a reason. Green checks alone do not establish that the original requirement is satisfied.

Trace the whole behavior before declaring an edit complete: who produces the value, who consumes
it, what happens after an interruption, and what evidence would expose a mistake. Apply these
checks within the requested scope; they do not authorize unrelated cleanup or additional gates.
