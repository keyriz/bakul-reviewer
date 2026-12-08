import { HostError, paginate, requestJson } from "./http.js";

const PER_PAGE = 50;
const DEVELOPER_ACCESS = 30;
const STATE = { opened: "open", merged: "merged", closed: "closed", locked: "closed" };

/** GitLab.com and self-managed GitLab adapter. See hosts/index.js for the shared interface. */
export function createGitLabHost({ repo, baseUrl, token, fetchImpl }) {
  const api = `${baseUrl}/api/v4/projects/${encodeURIComponent(repo)}`;
  const headers = token ? { "PRIVATE-TOKEN": token } : {};
  const call = (url, options = {}) => requestJson(url, { ...options, headers, fetchImpl });
  const membership = new Map();

  const toPull = (mr) => ({
    key: `gitlab:${repo}`,
    host: "gitlab",
    repo,
    number: mr.iid,
    ref: `!${mr.iid}`,
    title: mr.title,
    description: mr.description ?? "",
    url: mr.web_url,
    author: mr.author?.username ?? "unknown",
    sourceBranch: mr.source_branch,
    targetBranch: mr.target_branch,
    headSha: mr.sha,
    state: STATE[mr.state] ?? "closed",
    updatedAt: Date.parse(mr.updated_at),
  });

  /** A member is anyone with Developer access or higher (cached for this process). */
  async function lookupMember(userId) {
    if (!membership.has(userId)) {
      let member = false;
      try {
        const { data } = await call(`${api}/members/all/${userId}`);
        member = data.state === "active" && data.access_level >= DEVELOPER_ACCESS;
      } catch (err) {
        if (!(err instanceof HostError) || err.status !== 404) throw err;
      }
      membership.set(userId, member);
    }
    return membership.get(userId);
  }

  return {
    kind: "gitlab",
    key: `gitlab:${repo}`,
    repo,
    webUrl: `${baseUrl}/${repo}`,

    async whoami() {
      return (await call(`${baseUrl}/api/v4/user`)).data.username;
    },

    async listPulls(sinceMs) {
      const since = encodeURIComponent(new Date(sinceMs).toISOString());
      const query = `state=all&order_by=updated_at&sort=desc&updated_after=${since}&per_page=${PER_PAGE}`;
      const pulls = await paginate(async (page) => (await call(`${api}/merge_requests?${query}&page=${page}`)).data, {
        perPage: PER_PAGE,
      });
      return pulls.map(toPull);
    },

    async getPull(number) {
      return toPull((await call(`${api}/merge_requests/${number}`)).data);
    },

    async listComments(number) {
      const notes = await paginate(
        async (page) => (await call(`${api}/merge_requests/${number}/notes?sort=asc&order_by=created_at&per_page=100&page=${page}`)).data,
        { perPage: 100 },
      );
      // System notes ("changed the description", "added 1 commit") are not comments.
      return notes
        .filter((note) => !note.system)
        .map((note) => ({
          id: String(note.id),
          author: note.author?.username ?? "unknown",
          authorId: note.author?.id ?? null,
          memberHint: null, // looked up on demand, see isMember()
          body: note.body ?? "",
          createdAt: Date.parse(note.created_at),
          url: `${baseUrl}/${repo}/-/merge_requests/${number}#note_${note.id}`,
        }));
    },

    async isMember({ authorId }) {
      return authorId ? lookupMember(authorId) : false;
    },

    async postComment(number, body) {
      const { data } = await call(`${api}/merge_requests/${number}/notes`, { method: "POST", body: { body } });
      return { id: String(data.id), url: `${baseUrl}/${repo}/-/merge_requests/${number}#note_${data.id}` };
    },

    /**
     * Merge exactly `sha`. GitLab decides merge-commit vs fast-forward in the project settings,
     * so only "squash" can be chosen per merge request here.
     */
    async merge(number, { sha, method }) {
      try {
        const { data } = await call(`${api}/merge_requests/${number}/merge`, {
          method: "PUT",
          body: { sha, squash: method === "squash" },
        });
        return data.state === "merged"
          ? { ok: true, sha: data.merge_commit_sha ?? data.squash_commit_sha ?? data.sha }
          : { ok: false, error: `GitLab left the merge request in state "${data.state}".` };
      } catch (err) {
        if (err instanceof HostError && [401, 405, 406, 409, 422].includes(err.status)) {
          return { ok: false, error: err.body?.message ?? err.message };
        }
        throw err;
      }
    },

    gitSource(number) {
      return {
        url: `${baseUrl}/${repo}.git`,
        ref: `refs/merge-requests/${number}/head`,
        authHeader: token ? `Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}` : null,
      };
    },
  };
}
