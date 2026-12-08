# bakul-reviewer

[![tests](https://github.com/keyriz/bakul-reviewer/actions/workflows/test.yml/badge.svg)](https://github.com/keyriz/bakul-reviewer/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![node >= 20.12](https://img.shields.io/badge/node-%3E%3D20.12-brightgreen.svg)
![dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

**An AI code reviewer that also holds the merge button, for GitHub and GitLab.**

A teammate comments `/bakulreview` on a pull request. bakul-reviewer checks out the code in
a sandbox, has [Claude Code](https://claude.com/claude-code) review it with a strict
reviewer skill, posts the review as a comment, and merges the pull request if the review is
clean. If it is not clean, nothing is merged and the comment says exactly what to fix.

There is no database and no chat bot. Every request, review, and decision is a comment on
the pull request, so the history lives in your git host and nowhere else.

![The bakul-reviewer dashboard showing a review in progress, a merged pull request, one waiting for approval, and one with changes requested](docs/images/dashboard.png)

## How it works

```mermaid
sequenceDiagram
    actor R as Requester
    participant G as GitHub / GitLab
    participant B as bakul-reviewer
    participant C as Claude Code (sandboxed)

    R->>G: comment "/bakulreview"
    B->>G: poll for new commands
    B->>G: comment "Review started"
    B->>B: fetch the code into a sandbox
    B->>C: diff + reviewer skill
    C-->>B: findings with severities
    B->>G: comment with the full review
    alt no blocking findings
        B->>G: merge the reviewed commit
    else blocking findings
        B->>G: leave it open, list what to fix
    end
```

1. **Request.** Anyone allowed by your config comments `/bakulreview` on a pull request
   (GitHub) or merge request (GitLab).
2. **Review.** The reviewer runs Claude Code in headless mode with read-only tools over a
   sandbox checkout, guided by the [`bakul-code-review`](skills/bakul-code-review/SKILL.md)
   skill: correctness, security, blast radius, test evidence.
3. **Decide.** The decision comes from the findings, not from the model's opinion. Any
   finding at a severity in `merge.blockOn` blocks the merge. Anything unexpected blocks too.
4. **Merge.** A clean review is merged at exactly the commit that was reviewed. Protected
   branches wait for a maintainer to comment `/bakulapprove`.
5. **Deploy (optional).** A shell command of your choice runs after a merge into a branch.

## Who does what

| | Maintainer | Requester |
|---|---|---|
| Role | Runs the reviewer, owns the merge | Asks for a review and merge |
| Needs | A token with write access, Claude Code, this tool | Nothing to install |
| Does | `bakul serve` once, then approves protected merges | Comments `/bakulreview` |
| Guide | [Maintainer guide](docs/maintainer-guide.md) | [Requester guide](docs/requester-guide.md) |

One reviewer process serves the whole team. There is no separate client to install: the
pull request comment box is the client.

## Quick start

Try the dashboard with made-up data first. No tokens and no Claude login needed:

```bash
git clone https://github.com/keyriz/bakul-reviewer.git
cd bakul-reviewer
node bin/bakul.js serve --demo
```

Open <http://127.0.0.1:4517>, paste any pull request URL into the form, and watch a fake
review run.

To use it for real (maintainers):

```bash
npm link                      # optional: makes the "bakul" command available everywhere
bakul init                    # creates bakul.config.json
# edit bakul.config.json, then put GITHUB_TOKEN / GITLAB_TOKEN in a .env file next to it
bakul doctor                  # checks config, tokens, git and Claude Code
bakul review <pull-request-url>   # dry run: prints a review, posts and merges nothing
bakul serve                   # start reviewing
```

The [maintainer guide](docs/maintainer-guide.md) walks through every step, including which
token permissions you need.

## Requirements

- Node.js 20.12 or newer, and git
- [Claude Code](https://claude.com/claude-code) 2.1.257 or newer, logged in on the machine
  that runs the reviewer (only that machine; requesters need nothing)
- A GitHub or GitLab token that may comment on and merge pull requests in your repositories

bakul-reviewer itself has no npm dependencies.

## Commands

| Command | What it does |
|---|---|
| `bakul init` | Create `bakul.config.json` in the current folder |
| `bakul doctor` | Check the config, tokens, git and Claude Code |
| `bakul serve` | Watch the repositories, review and merge on request, serve the dashboard |
| `bakul serve --watch-only` | Dashboard only: never reviews or merges |
| `bakul serve --demo` | Dashboard with made-up data |
| `bakul review <url>` | Review once and print the result. Posts nothing, merges nothing |
| `bakul request <url> [note]` | Ask for a review from the terminal |
| `bakul status [--json]` | List recent requests and where they stand |

On a pull request:

| Comment | Who | Effect |
|---|---|---|
| `/bakulreview` | Requesters | Review this pull request and merge it if clean |
| `/bakulreview <note>` | Requesters | Same, with a note for the reviewer |
| `/bakulapprove` | Maintainers | Merge a clean review into a protected branch |

Both command names can be changed in the config.

## Configuration

`bakul.config.json` (see [`bakul.config.example.json`](bakul.config.example.json)):

| Key | Default | Meaning |
|---|---|---|
| `repos` | required | Repositories to watch: `{ "host": "github" \| "gitlab", "repo": "owner/name" }`. Add `baseUrl` for GitHub Enterprise or self-managed GitLab, and `tokenEnv` to read the token from another variable |
| `requesters` | `"members"` | Who may ask: `"members"` (repository owners, organization members and collaborators on GitHub; Developer and above on GitLab), `"anyone"`, or a list of usernames |
| `maintainers` | `[]` | Who may `/bakulapprove`. Empty means only the reviewer account itself |
| `protectedBranches` | `main`, `master`, `production`, `release/*` | Branches that need a maintainer's approval before merging |
| `merge.auto` | `true` | `false` makes every clean review wait for approval |
| `merge.method` | `"merge"` | `merge`, `squash` or `rebase` |
| `merge.blockOn` | `critical`, `high`, `medium` | Severities that block a merge. `critical` can never be removed |
| `engine.model` | `null` | Claude model to use; `null` uses your Claude Code default |
| `engine.timeoutMinutes` | `20` | Stop a review that takes longer |
| `engine.maxBudgetUsd` | `null` | Spending cap per review |
| `deploy` | `{}` | Shell command to run after a merge, per target branch |
| `pollSeconds` | `30` | How often to look for new commands |
| `historyDays` | `14` | How far back the dashboard looks |
| `port` | `4517` | Dashboard port (bound to `127.0.0.1` only) |

Tokens are read from the environment (`GITHUB_TOKEN`, `GITLAB_TOKEN`) or from a `.env` file
next to the config. A token written inside the config file is rejected.

## The reviewer skill

The review is driven by [`skills/bakul-code-review`](skills/bakul-code-review/SKILL.md), a
plain-markdown skill you can read, fork, and tune. It is also a normal Claude Code skill, so
you can copy the folder into `~/.claude/skills/` and use it in your own sessions.

It asks for evidence over impressions: every finding names a file and line and the concrete
situation in which it goes wrong, graded `critical`, `high`, `medium`, `low` or `nit`. It
draws on Google's engineering practices for code review, the OWASP Top 10 and Code Review
Guide, the CWE Top 25, and Conventional Comments. Credits are at the end of the skill.

## Security

A merge bot reads code written by other people, so it is built to distrust that code:

- Claude gets read-only tools (`Read`, `Grep`, `Glob`): no shell, no edits, no network.
- File reads are confined to the sandbox checkout, and git host tokens are removed from the
  review process, so a prompt injection has nothing to steal.
- Nothing from the pull request is ever executed: no install, no build, no tests, no hooks.
- Pull request text is passed to the model as data, and attempts to instruct the reviewer
  are reported as findings.
- The model's verdict is advisory. Code decides, from the graded findings, and fails closed.
- Only the commit that was reviewed can be merged. A push after the review cancels it.
- Status is trusted only from comments written by the reviewer account.

Details and the remaining risks are in [How it works](docs/how-it-works.md). To report a
vulnerability, see [SECURITY.md](SECURITY.md).

An AI review is a strong second pair of eyes, not a guarantee. Keep branch protection on
for the branches that matter, and keep `main` behind `/bakulapprove`.

## Development

```bash
npm test          # node --test, no dependencies to install
npm run demo      # dashboard with made-up data
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## 🍜 Buy me a noodle

I like noodles. If bakul-reviewer saved you a review or two, you can buy me a bowl.

_Donation link coming soon._ Until then, a ⭐ on the repository is just as welcome.

## Why "bakul"?

A *bakul* is a woven bamboo basket, and in Javanese also the market seller who carries one.
You bring your goods, the bakul looks them over, and only the good ones go on the stall.

## License

[MIT](LICENSE) © Keyriz
