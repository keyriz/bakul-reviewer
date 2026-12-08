import { HostError, paginate, requestJson } from "./http.js";

const PER_PAGE = 50;
const MEMBER_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** GitHub.com and GitHub Enterprise Server adapter. See hosts/index.js for the shared interface. */
export function createGitHubHost({ repo, baseUrl, token, fetchImpl }) {
  const isDotCom = baseUrl === "https://github.com";
  const api = isDotCom ? "https://api.github.com" : `${baseUrl}/api/v3`;
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const call = (path, options = {}) => requestJson(`${api}${path}`, { ...options, headers, fetchImpl });

  const toPull = (pr) => ({
    key: `github:${repo}`,
    host: "github",
    repo,
    number: pr.number,
    ref: `#${pr.number}`,
    title: pr.title,
    description: pr.body ?? "",
    url: pr.html_url,
    author: pr.user?.login ?? "unknown",
    sourceBranch: pr.head.ref,
    targetBranch: pr.base.ref,
    headSha: pr.head.sha,
    state: pr.merged_at ? "merged" : pr.state === "open" ? "open" : "closed",
    updatedAt: Date.parse(pr.updated_at),
  });

  return {
    kind: "github",
    key: `github:${repo}`,
    repo,
    webUrl: `${baseUrl}/${repo}`,

    async whoami() {
      return (await call("/user")).data.login;
    },

    /** Pull requests touched since `sinceMs`, newest first. */
    async listPulls(sinceMs) {
      const pulls = await paginate(
        async (page) => (await call(`/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`)).data,
        { perPage: PER_PAGE, keepGoing: (batch) => Date.parse(batch.at(-1).updated_at) >= sinceMs },
      );
      return pulls.filter((pr) => Date.parse(pr.updated_at) >= sinceMs).map(toPull);
    },

    async getPull(number) {
      return toPull((await call(`/repos/${repo}/pulls/${number}`)).data);
    },

    async listComments(number) {
      const comments = await paginate(
        async (page) => (await call(`/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`)).data,
        { perPage: 100 },
      );
      return comments.map((comment) => ({
        id: String(comment.id),
        author: comment.user?.login ?? "unknown",
        authorId: comment.user?.id ?? null,
        // GitHub already tells us how the author relates to the repository.
        memberHint: MEMBER_ASSOCIATIONS.has(comment.author_association),
        body: comment.body ?? "",
        createdAt: Date.parse(comment.created_at),
        url: comment.html_url,
      }));
    },

    /** Owners, organization members and collaborators count as members. */
    async isMember({ memberHint }) {
      return Boolean(memberHint);
    },

    async postComment(number, body) {
      const { data } = await call(`/repos/${repo}/issues/${number}/comments`, { method: "POST", body: { body } });
      return { id: String(data.id), url: data.html_url };
    },

    /** Merge exactly `sha`. If the branch moved since the review, GitHub refuses and so do we. */
    async merge(number, { sha, method }) {
      try {
        const { data } = await call(`/repos/${repo}/pulls/${number}/merge`, {
          method: "PUT",
          body: { sha, merge_method: method },
        });
        return data.merged ? { ok: true, sha: data.sha } : { ok: false, error: data.message ?? "GitHub did not merge the pull request." };
      } catch (err) {
        if (err instanceof HostError && [405, 409, 422].includes(err.status)) {
          return { ok: false, error: err.body?.message ?? err.message };
        }
        throw err;
      }
    },

    /** What `git fetch` needs to get the pull request head. The token travels in a header, not the URL. */
    gitSource(number) {
      return {
        url: `${baseUrl}/${repo}.git`,
        ref: `refs/pull/${number}/head`,
        authHeader: token ? `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` : null,
      };
    },
  };
}
