# Security policy

bakul-reviewer holds a token that can merge code, so security reports are taken seriously.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Use GitHub's private reporting instead: open the repository's **Security** tab and choose
**Report a vulnerability**. Include what you found, how to reproduce it, and what an
attacker could do with it.

You can expect a first answer within a week.

## What counts

Especially welcome are reports about:

- a pull request causing a merge that the configured policy should have blocked
- the review process reading files outside its sandbox, or leaking a token
- anything from a pull request being executed on the reviewer machine
- forging a review, status or approval without being the reviewer account or a maintainer
- another website or local user triggering actions through the dashboard

The security model and its known limits are described in
[docs/how-it-works.md](docs/how-it-works.md#security-model).

## Supported versions

Only the latest release receives fixes.
