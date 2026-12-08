# Blast radius

"The fix works" answers the local question. Blast radius answers the other one: **what else
could this change affect, and do we know that or are we assuming it?**

This is a bounded check, two hops out. It is not an architecture audit.

## When it matters

Check the blast radius when the change touches something that is:

- **exported or public**: used outside its own module or package;
- **shared**: a utility, hook, service, base class, type, schema, or configuration value with
  more than one consumer;
- **of unknown reach**: you have not already read every place that uses it.

Skip it for changes contained in a private symbol with no outside callers, or in a leaf file
that nothing imports (a page, a script, a test).

## Steps

### 1. List the boundary-crossing symbols

From the diff, list every exported function, class, type, component, route, event, database
column, or configuration key whose **signature, behavior, or existence** changed. Not every
changed line, only the ones other code can observe.

### 2. Find the dependents, two hops out

- **Hop 1:** everything that imports, calls, or reads a changed symbol. Search for the
  symbol's name across the repository, then confirm each hit really refers to this symbol and
  not to an unrelated one with the same name.
- **Hop 2:** everything that calls those callers. Stop here.

Search; do not rely on a belief such as "only the settings page uses this". That belief is
exactly what this check exists to test. Remember the less obvious consumers: string-based
lookups, dependency injection, reflection, templates, serialized names in stored data, and
other services that call an API route.

### 3. Compare reach with coverage

For each dependent, ask: is it unaffected by the actual behavior change, was it updated in
this same pull request, or is it covered by a test that exercises the path through the changed
symbol?

### 4. Classify

| Level | Meaning |
|---|---|
| `low` | No dependents outside the files in this pull request, or the symbol is effectively private. |
| `medium` | A handful of dependents, all identified, each either unaffected or updated or covered by a test. |
| `high` | Wide fan-out; a public or cross-service boundary; dependents this pull request did not touch whose behavior changes; or a hop-2 dependent with no test over the affected path. |

### 5. Turn the result into findings

- `low` or `medium`: record what you checked under `verified`.
- `high`: this alone does not block the merge, but every dependent that **will behave
  differently and was not updated** is a finding, graded by what breaks. List dependents you
  could not examine under `notVerified`.

## Example

A change renames the field `total` to `grandTotal` in the object returned by
`calculateOrder()`.

```
calculateOrder()            changed: return shape
├─ checkout/summary.js      updated in this pull request
├─ invoices/render.js       NOT updated, still reads .total   -> finding (high)
└─ reports/export.js        NOT updated, reads .total in a nightly job -> finding (high)
   └─ jobs/nightly.js       hop 2, calls export.js, no test
```

Blast radius: `high`. Two findings, one line each in `notVerified` for anything unread.
