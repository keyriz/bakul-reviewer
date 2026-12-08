# Maintainer guide

You have full access to the repositories. You run the reviewer, you decide the merge policy,
and you approve merges into protected branches. This guide takes you from nothing to a
running reviewer.

## What you are setting up

One long-running process, `bakul serve`, on a machine you control: your own computer, or a
small server. It:

- polls your repositories for `/bakulreview` comments,
- reviews each request with Claude Code in a sandbox,
- comments, merges, and optionally deploys under **your token**,
- serves a dashboard on `http://127.0.0.1:4517`.

Requesters install nothing. They only write comments.

## 1. Install

You need Node.js 20.12 or newer, git, and [Claude Code](https://claude.com/claude-code)
2.1.257 or newer.

```bash
git clone https://github.com/keyriz/bakul-reviewer.git
cd bakul-reviewer
npm link            # optional: makes "bakul" available as a command
```

Without `npm link`, use `node /path/to/bakul-reviewer/bin/bakul.js` wherever this guide
says `bakul`.

Make sure Claude Code works for the user that will run the reviewer: run `claude` once and
log in, or set `ANTHROPIC_API_KEY`. Every review uses that account's usage.

## 2. Choose the reviewer account

The reviewer comments and merges as the owner of the token you give it. Two options:

- **A dedicated bot account** (recommended for teams). Reviews come from a clearly named
  account such as `yourteam-bakul`, and you approve protected merges from your own account.
- **Your own account.** Fine for personal projects. Reviews appear under your name.

## 3. Create a token

### GitHub

A fine-grained personal access token limited to the repositories you want reviewed, with:

| Permission | Access | Why |
|---|---|---|
| Contents | Read and write | Fetch the code, and merge |
| Pull requests | Read and write | Read pull requests, post review comments |
| Metadata | Read | Required by GitHub |

A classic token with the `repo` scope also works. The account must have write access to the
repository.

### GitLab

A personal, project or group access token with the `api` scope. The account needs at least
the Developer role, and whatever role your branch rules require to merge into the branches
you want merged automatically.

### Store it

Put the token in a `.env` file next to your config, never in the config itself:

```bash
GITHUB_TOKEN=...
GITLAB_TOKEN=...
```

`.env` and `bakul.config.json` are already in `.gitignore`. Use `tokenEnv` in a repository
entry if you need different tokens for different repositories.

## 4. Configure

```bash
mkdir my-reviewer && cd my-reviewer
bakul init
```

Edit `bakul.config.json`. A typical team setup:

```json
{
  "repos": [
    { "host": "github", "repo": "your-org/storefront" },
    { "host": "gitlab", "repo": "your-group/payments-api" }
  ],
  "requesters": "members",
  "maintainers": ["your-username"],
  "protectedBranches": ["main", "release/*"],
  "merge": { "auto": true, "method": "squash", "blockOn": ["critical", "high", "medium"] },
  "engine": { "maxBudgetUsd": 2 },
  "deploy": { "develop": "ssh deploy@staging ./deploy.sh" }
}
```

The decisions that matter:

- **`requesters`**: who may trigger a review (and therefore a merge). `"members"` means
  repository owners, organization members and collaborators on GitHub, or Developer and
  above on GitLab. Note that on GitHub this includes organization members who cannot push
  to the repository themselves. Use a list of usernames for tighter control. Avoid `"anyone"` on public repositories: strangers could
  spend your Claude usage.
- **`maintainers`**: who may approve merges into protected branches with `/bakulapprove`.
  If you leave it empty, only the reviewer account itself can approve.
- **`protectedBranches`**: a clean review of a pull request into one of these waits for a
  maintainer. Everything else merges on its own.
- **`merge.blockOn`**: which severities stop a merge. Start with the default. `critical`
  always blocks.
- **`merge.auto`**: set to `false` if you want to approve every merge yourself.

All options are listed in the [README](../README.md#configuration).

## 5. Check and dry-run

```bash
bakul doctor
```

This checks Node, git, the config, Claude Code, and that every token can reach its
repository.

Then review a real pull request without touching it:

```bash
bakul review https://github.com/your-org/storefront/pull/12
```

This prints the review and the decision it would lead to. It posts nothing and merges
nothing. Run it on a few pull requests you know well and see whether you agree. If the
reviewer is too strict or too loose for your codebase, tune the skill (see below) before
you let it merge.

## 6. Run

```bash
bakul serve
```

Leave it running. Open <http://127.0.0.1:4517> for the dashboard. To keep it alive on a
server, use whatever you already use for long-running processes (systemd, pm2, a container,
a terminal multiplexer).

Useful variants:

- `bakul serve --watch-only`: dashboard only. Handy on a second machine: it shows status
  but never reviews or merges. **Run only one reviewing instance per repository.**
- `bakul status`: the same list in the terminal.

Stopping and restarting is safe. All state is in the pull request comments. A review that
was interrupted is reported as failed after a while, and the requester can ask again.

## 7. Your daily job

Mostly nothing. The cases that need you:

| Situation | What to do |
|---|---|
| ⏸️ A clean review waits on a protected branch | Read the review, then comment `/bakulapprove` on the pull request |
| A requester disagrees with a finding | You decide. Merge by hand if the finding is wrong |
| ⚠️ Merge failed | Usually a conflict, a failing required check, or a missing permission. The comment says which |
| ⚠️ Review failed | Check the terminal running `bakul serve` for the reason |

`/bakulapprove` merges exactly the commit that was reviewed. If someone pushes after the
review, the approval is refused and a new `/bakulreview` is needed.

## Deploying after a merge

`deploy` maps a target branch to a shell command:

```json
"deploy": {
  "develop": "ssh deploy@staging ./deploy.sh",
  "main": "./scripts/release.sh"
}
```

The command runs on the reviewer machine after a successful merge into that branch, with
these environment variables: `BAKUL_HOST`, `BAKUL_REPO`, `BAKUL_PULL_NUMBER`,
`BAKUL_TARGET_BRANCH`, `BAKUL_MERGE_SHA`. Its output goes to the reviewer's terminal, and
only "finished" or "failed" is posted on the pull request. If your git host already deploys
on push, leave `deploy` empty.

## Tuning the reviewer

The review behavior is defined in plain markdown under
[`skills/bakul-code-review`](../skills/bakul-code-review/SKILL.md):

- `SKILL.md`: the workflow and the output format
- `references/severity.md`: what each severity means, with examples
- `references/review-checklist.md` and `references/security-checklist.md`: what to look for
- `references/blast-radius.md`: how far a change reaches

Edit these to match your codebase, for example by adding your own rules to the checklist.
Keep the "Output" section of `SKILL.md` intact: the reviewer needs that format to decide.

## Costs

Each review is one Claude Code session and counts against the account that runs the
reviewer. Set `engine.maxBudgetUsd` to cap a single review and `engine.model` to pick a
cheaper or stronger model. Restrict `requesters` so only your team can start reviews.

## Keep your safety net

bakul-reviewer adds a reviewer; it does not replace your other protections.

- Keep branch protection and required status checks on your git host. bakul-reviewer does
  not run tests. If a required check fails, the host refuses the merge and the reviewer
  reports it.
- Keep your most important branches in `protectedBranches`.
- Read [How it works](how-it-works.md) for the security model and its limits.
