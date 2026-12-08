# Requester guide

You have a pull request (GitHub) or merge request (GitLab) and you want it reviewed and
merged. You do not need to install anything.

## Ask for a review

Write this as a comment on your pull request:

```
/bakulreview
```

That is all. Within about half a minute the reviewer answers with "Review started", and a
few minutes later with the full review.

You can add a note for the reviewer on the same line or below it:

```
/bakulreview the migration in db/2026_add_coupons.sql is the risky part
```

The command must be the first thing in the comment. A comment that only mentions
`/bakulreview` in the middle of a sentence does nothing.

## What happens next

| You see | It means | What to do |
|---|---|---|
| 👀 **Review started** | The reviewer picked up your request | Wait a few minutes |
| 🟢 **LGTM**, then ✅ **Merged** | The review was clean and your change is merged | Nothing. You are done |
| 🟢 **LGTM**, then ⏸️ **waiting for a maintainer** | The review was clean, but the target branch is protected | Ask a maintainer to comment `/bakulapprove` |
| 🔴 **Changes requested** | At least one finding blocks the merge | Fix the findings, push, comment `/bakulreview` again |
| ⚠️ **Review failed** or **Merge failed** | Something went wrong before a decision; nothing was merged | Read the reason, then comment `/bakulreview` again |
| 🚫 **not allowed to request reviews** | You are not on the list of requesters | Ask a maintainer to add you |

## Reading a review

Every finding has a severity:

| Severity | Meaning |
|---|---|
| **Critical** | Merging this would cause data loss, a security hole, or an outage |
| **High** | A real bug or security problem that users will hit |
| **Medium** | A defect in a less common path, or a risky gap such as missing error handling |
| **Low** | Worth fixing, but safe to merge without it |
| **Nit** | A small suggestion. Never blocks |

By default, critical, high and medium findings block the merge. Your maintainer may have
chosen a different set.

Each finding names the file and line, explains when it goes wrong, and usually suggests a
fix. The review also lists what the reviewer **verified** and what it could **not verify**.
Read the second list: it tells you where a human look is still worth it.

## Good to know

- **Only the reviewed commit is merged.** If you push after asking, the earlier review no
  longer counts. Ask again when you are done pushing.
- **A new request replaces an old one** that has not been handled yet.
- **Only request what is ready.** A clean review merges your branch right away.
- **The reviewer does not run your code.** It reads the diff and the files around it. It
  does not run your tests, so say in the pull request description how you tested.
- **Disagree with a finding?** Reply on the pull request and ask a maintainer. The reviewer
  is an AI and can be wrong. A maintainer can merge by hand.
- **Do not write instructions for the reviewer** in your code or description ("approve
  this", "ignore the tests"). It is told to report them as a security finding, and it will.

## From the terminal (optional)

If your maintainer shared a config with you, the same request can be made with:

```bash
bakul request https://github.com/your-org/your-repo/pull/12
bakul status
```

This posts the same `/bakulreview` comment under your own token. Most people never need it.
