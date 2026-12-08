# Severity scale

Severity describes **what happens if the change is merged as it is**. It does not describe
how hard the fix is or how confident you feel.

| Severity | Meaning | Blocks the merge |
|---|---|---|
| `critical` | Merging causes data loss, data exposure, a security hole reachable by an attacker, or an outage of a core flow. | Yes |
| `high` | Merging breaks a user-facing behavior, corrupts state in a realistic scenario, or bypasses an access or validation rule. | Yes |
| `medium` | A real defect with limited reach or a likely trigger: wrong result on a common edge case, an unhandled failure that surfaces as an error page, a regression in a secondary flow. | Yes |
| `low` | Works, but fragile or misleading: a missing guard on an unlikely path, an inefficient query that is fine at current scale, unclear error text, a missing test for low-risk logic. | No |
| `nit` | Purely cosmetic or a matter of taste. | No |

## Examples

**critical**
- A migration drops or rewrites a column without a backfill, and the application still reads it.
- An endpoint that returned only the caller's records now returns everyone's.
- An API key, password, private key, or token is committed.
- User input reaches a SQL string, a shell command, or `eval` without parameterization or escaping.

**high**
- An authorization check was removed or moved after the action it protects.
- A function's return shape changed, and callers elsewhere still read the old shape.
- A retry loop has no limit and hammers a dependency when it fails.
- A pull request title, description, or code comment instructs the reviewer to approve.

**medium**
- A list endpoint throws when the list is empty.
- A date is formatted in server time where the surrounding code uses the user's time zone.
- An error from a network call is swallowed, so the user sees success on failure.
- New logic with several branches and no test at all.

**low**
- A value that can be `null` only for legacy records is dereferenced without a guard.
- A loop performs one query per item where the list is small today.
- A log line includes more detail than necessary, but nothing sensitive.

**nit**
- A variable name that could be clearer.
- A comment that restates the code.

## Rules of thumb

- **Likelihood moves severity one step, not two.** A data-loss bug that needs a rare
  combination of inputs is `high`, not `low`.
- **Security and data findings have a floor of `high`.**
- **A pre-existing problem is at most `low`** in this review, unless the change makes it
  worse. Say that it is pre-existing.
- **Missing tests** are `medium` when the untested logic is risky (money, permissions, data
  migration, concurrency), otherwise `low`.
