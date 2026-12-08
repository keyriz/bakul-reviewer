/**
 * An in-memory git host with the same interface as the GitHub and GitLab adapters.
 * It backs the automated tests and `bakul serve --demo`, so both exercise the real
 * reviewer logic without touching the network.
 */

export function createMemoryHost({ kind = "github", repo, botLogin = "bakul-bot", members = [], clock = Date.now }) {
  const pulls = new Map();
  const comments = new Map();
  const memberSet = new Set(members.map((name) => name.toLowerCase()));
  const sigil = kind === "gitlab" ? "!" : "#";
  const webUrl = `https://${kind}.example/${repo}`;
  const pullUrl = (number) => (kind === "gitlab" ? `${webUrl}/-/merge_requests/${number}` : `${webUrl}/pull/${number}`);
  let nextCommentId = 1000;

  const touch = (number, at) => {
    const pull = pulls.get(number);
    pull.updatedAt = Math.max(pull.updatedAt, at);
  };

  function addComment(number, author, body, at = clock()) {
    const id = String(nextCommentId++);
    const comment = { id, author, authorId: author, memberHint: null, body, createdAt: at, url: `${pullUrl(number)}#comment-${id}` };
    comments.get(number).push(comment);
    touch(number, at);
    return comment;
  }

  return {
    kind,
    key: `${kind}:${repo}`,
    repo,
    webUrl,

    // --- test and demo helpers ---
    addPull({ number, title, author, sourceBranch, targetBranch, headSha, description = "", createdAt = clock() }) {
      pulls.set(number, {
        key: `${kind}:${repo}`, host: kind, repo, number, ref: `${sigil}${number}`, title, description,
        url: pullUrl(number), author, sourceBranch, targetBranch, headSha, state: "open", updatedAt: createdAt,
      });
      comments.set(number, []);
      return pulls.get(number);
    },
    addComment,
    /** Simulate a new commit pushed to the pull request. */
    push(number, headSha, at = clock()) {
      pulls.get(number).headSha = headSha;
      touch(number, at);
    },
    setState(number, state, at = clock()) {
      pulls.get(number).state = state;
      touch(number, at);
    },
    commentsOf: (number) => comments.get(number),

    // --- host interface ---
    async whoami() {
      return botLogin;
    },
    async listPulls(sinceMs) {
      return [...pulls.values()].filter((pull) => pull.updatedAt >= sinceMs).map((pull) => ({ ...pull }));
    },
    async getPull(number) {
      return { ...pulls.get(number) };
    },
    async listComments(number) {
      return comments.get(number).map((comment) => ({ ...comment }));
    },
    async isMember({ author }) {
      return memberSet.has(String(author).toLowerCase());
    },
    async postComment(number, body) {
      const comment = addComment(number, botLogin, body);
      return { id: comment.id, url: comment.url };
    },
    async merge(number, { sha }) {
      const pull = pulls.get(number);
      if (pull.state !== "open") return { ok: false, error: "The pull request is not open." };
      if (pull.headSha !== sha) return { ok: false, error: "Head branch was modified. Review and try the merge again." };
      pull.state = "merged";
      touch(number, clock());
      return { ok: true, sha: `m${sha.slice(0, 6)}` };
    },
    gitSource(number) {
      return { url: `${webUrl}.git`, ref: `refs/pull/${number}/head`, authHeader: null };
    },
  };
}
