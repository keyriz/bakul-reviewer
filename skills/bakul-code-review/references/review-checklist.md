# Correctness checklist

Use this as a prompt for what to look at, not as a form to fill in. Report only what you
actually find.

## Logic

- Does the code do what the description says, in every branch, not only the main one?
- Boundaries: empty, zero, one, many, maximum, negative, and "missing entirely".
- Conditions: inverted checks, `&&` versus `||`, off-by-one in ranges and pagination.
- Types and shapes: can a value be `null`, `undefined`, a string where a number is expected,
  or an object with a field missing?
- State: is something read before it is initialized, or used after it was released?

## Failure handling

- What happens when the call that can fail does fail? Is the error handled, propagated, or
  silently swallowed?
- Does a partial failure leave data half-written? Is there a transaction or a compensating
  step where one is needed?
- Are resources released on the error path too: connections, file handles, locks, timers?
- Do error messages shown to users avoid leaking internals?

## Concurrency and ordering

- Two requests at the same time: can they both pass a check and both write?
- Is shared state mutated without coordination? Is a cache updated before the write commits?
- Does the code rely on an ordering that is not guaranteed (object keys, unsorted queries,
  parallel promises)?

## Contracts and compatibility

- Did a function signature, return shape, event payload, or API response change? Who else
  reads it? (See `blast-radius.md`.)
- Database changes: is the migration reversible, safe on a populated table, and compatible
  with the previous version of the code during a rolling deploy?
- Configuration: is a new required setting documented and given a safe default?
- Dependencies: is a new or upgraded package necessary, maintained, and pinned? Does the
  lockfile change match the manifest change?

## Performance

- A query, network call, or heavy computation inside a loop.
- Unbounded growth: a list loaded without a limit, a cache without eviction.
- Work moved onto a hot path (every request, every render) that used to run rarely.

Only report performance issues you can tie to a realistic load. "Could be faster" is a nit.

## Tests

- Is the new behavior exercised by a test that would fail without the change?
- Do tests assert on outcomes, or only that a mock was called?
- Is the unhappy path covered where it matters?
- Were existing tests deleted or loosened to make the change pass? That needs a reason.

## Readability that affects correctness

- Dead code, leftover debugging output, commented-out blocks.
- A comment or name that now says the opposite of what the code does.
- Duplicated logic that will drift apart.
