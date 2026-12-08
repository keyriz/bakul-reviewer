# Contributing

Thanks for taking a look. Bug reports, fixes, and improvements to the reviewer skill are all
welcome.

## Getting started

```bash
git clone https://github.com/keyriz/bakul-reviewer.git
cd bakul-reviewer
npm test          # runs the whole suite; there is nothing to install
npm run demo      # dashboard with made-up data on http://127.0.0.1:4517
```

You need Node.js 20.12 or newer. The tests use an in-memory git host and a fake review
engine, so they need no token and no Claude login.

## Ground rules

- **No runtime dependencies.** The project runs on Node's standard library on purpose: a
  tool that holds a merge token should have a small supply chain. Please do not add packages.
- **Fail closed.** When something is unclear or malformed, the answer is "do not merge".
  A change that makes a merge more likely needs a test that shows why it is safe.
- **Tests come with the change.** `src/policy.js`, `src/runs.js` and `src/protocol.js` are
  pure functions; test them directly. For behavior across steps, add a case to
  `test/reviewer.test.js`.
- **Demo data stays fictional.** No real repositories, people, or review content.
- **Never commit secrets.** `bakul.config.json` and `.env` are ignored for that reason.

## Changing the reviewer skill

The skill lives in `skills/bakul-code-review/`. If you change what the reviewer looks for,
say in the pull request what kind of change it now catches or stops flagging, ideally with a
before and after from `bakul review <url>` on a public pull request.

The "Output" section of `SKILL.md` is a contract with `src/review.js`. Change both together.

## Adding a git host

Hosts implement the small interface described at the top of `src/hosts/index.js`. Copy
`src/hosts/github.js`, add URL parsing to `parsePullUrl`, and add tests like the ones in
`test/hosts.test.js` that use a fake `fetch`.

## Pull requests

- Branch from `main`, keep the change focused, and describe what you tested.
- `npm test` must pass.
- Security problems go through [SECURITY.md](SECURITY.md), not a public pull request.
