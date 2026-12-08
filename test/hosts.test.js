import assert from "node:assert/strict";
import { test } from "node:test";

import { createGitHubHost } from "../src/hosts/github.js";
import { createGitLabHost } from "../src/hosts/gitlab.js";
import { matchRepo, parsePullUrl } from "../src/hosts/index.js";

/** A fake `fetch` that answers from a route table and records every call. */
function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, method: options.method, headers: options.headers, body: options.body ? JSON.parse(options.body) : null });
    const key = `${options.method} ${url}`;
    const route = Object.entries(routes).find(([pattern]) => key.startsWith(pattern));
    if (!route) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    const { status = 200, body } = route[1];
    return new Response(JSON.stringify(body), { status });
  };
  return { fetchImpl, calls };
}

test("pull request URLs are parsed for both hosts", () => {
  assert.deepEqual(parsePullUrl("https://github.com/acme/shop/pull/12"), { host: "github", baseUrl: "https://github.com", repo: "acme/shop", number: 12 });
  assert.deepEqual(parsePullUrl(" https://gitlab.com/acme/group/api/-/merge_requests/34/ "), { host: "gitlab", baseUrl: "https://gitlab.com", repo: "acme/group/api", number: 34 });
  assert.equal(parsePullUrl("https://git.example.org/acme/api/-/merge_requests/5").baseUrl, "https://git.example.org");
  assert.equal(parsePullUrl("http://github.com/acme/shop/pull/12"), null);
  assert.equal(parsePullUrl("https://github.com/acme/shop/issues/12"), null);
  assert.equal(parsePullUrl("not a url"), null);
});

test("a parsed URL only matches a configured repository", () => {
  const repos = [{ host: "github", baseUrl: "https://github.com", repo: "acme/shop" }];
  assert.equal(matchRepo(parsePullUrl("https://github.com/ACME/Shop/pull/1"), repos), repos[0]);
  assert.equal(matchRepo(parsePullUrl("https://github.com/acme/other/pull/1"), repos), null);
  assert.equal(matchRepo(parsePullUrl("https://github.example.com/acme/shop/pull/1"), repos), null);
});

test("GitHub: pull requests and comments are mapped to the shared shape", async () => {
  const api = "https://api.github.com";
  const { fetchImpl, calls } = fakeFetch({
    [`GET ${api}/repos/acme/shop/pulls/12`]: {
      body: { number: 12, title: "Add coupons", body: null, html_url: "https://github.com/acme/shop/pull/12", user: { login: "sari" }, head: { ref: "feat/coupons", sha: "abc" }, base: { ref: "develop" }, state: "open", merged_at: null, updated_at: "2026-01-05T09:00:00Z" },
    },
    [`GET ${api}/repos/acme/shop/issues/12/comments`]: {
      body: [
        { id: 1, user: { login: "sari", id: 5 }, author_association: "COLLABORATOR", body: "/bakulreview", created_at: "2026-01-05T09:01:00Z", html_url: "https://github.com/acme/shop/pull/12#issuecomment-1" },
        { id: 2, user: { login: "stranger", id: 6 }, author_association: "NONE", body: "/bakulreview", created_at: "2026-01-05T09:02:00Z", html_url: "https://github.com/acme/shop/pull/12#issuecomment-2" },
      ],
    },
  });
  const host = createGitHubHost({ repo: "acme/shop", baseUrl: "https://github.com", token: "test-token", fetchImpl });

  const pull = await host.getPull(12);
  assert.deepEqual({ ref: pull.ref, state: pull.state, sourceBranch: pull.sourceBranch, targetBranch: pull.targetBranch, headSha: pull.headSha, description: pull.description }, { ref: "#12", state: "open", sourceBranch: "feat/coupons", targetBranch: "develop", headSha: "abc", description: "" });

  const comments = await host.listComments(12);
  assert.equal(await host.isMember(comments[0]), true);
  assert.equal(await host.isMember(comments[1]), false);
  assert.equal(comments[0].createdAt, Date.parse("2026-01-05T09:01:00Z"));
  assert.equal(calls[0].headers.Authorization, "Bearer test-token");
});

test("GitHub: merging pins the reviewed commit and reports refusals", async () => {
  const api = "https://api.github.com";
  const ok = fakeFetch({ [`PUT ${api}/repos/acme/shop/pulls/12/merge`]: { body: { merged: true, sha: "merged1" } } });
  const host = createGitHubHost({ repo: "acme/shop", baseUrl: "https://github.com", token: "t", fetchImpl: ok.fetchImpl });
  assert.deepEqual(await host.merge(12, { sha: "abc", method: "squash" }), { ok: true, sha: "merged1" });
  assert.deepEqual(ok.calls[0].body, { sha: "abc", merge_method: "squash" });

  const moved = fakeFetch({ [`PUT ${api}/repos/acme/shop/pulls/12/merge`]: { status: 409, body: { message: "Head branch was modified. Review and try the merge again." } } });
  const refused = createGitHubHost({ repo: "acme/shop", baseUrl: "https://github.com", token: "t", fetchImpl: moved.fetchImpl });
  assert.deepEqual(await refused.merge(12, { sha: "abc", method: "merge" }), { ok: false, error: "Head branch was modified. Review and try the merge again." });
});

test("GitHub: the token never appears in the fetch URL", () => {
  const host = createGitHubHost({ repo: "acme/shop", baseUrl: "https://github.com", token: "secret-token", fetchImpl: fetch });
  const source = host.gitSource(12);
  assert.equal(source.url, "https://github.com/acme/shop.git");
  assert.equal(source.ref, "refs/pull/12/head");
  assert.equal(source.url.includes("secret-token"), false);
  assert.match(source.authHeader, /^Authorization: Basic /);
});

test("GitHub Enterprise uses the /api/v3 prefix", async () => {
  const { fetchImpl, calls } = fakeFetch({ "GET https://github.example.com/api/v3/user": { body: { login: "bakul-bot" } } });
  const host = createGitHubHost({ repo: "acme/shop", baseUrl: "https://github.example.com", token: "t", fetchImpl });
  assert.equal(await host.whoami(), "bakul-bot");
  assert.equal(calls[0].url, "https://github.example.com/api/v3/user");
});

test("GitLab: merge requests, notes and membership are mapped", async () => {
  const api = "https://gitlab.com/api/v4/projects/acme%2Fgroup%2Fapi";
  const { fetchImpl, calls } = fakeFetch({
    [`GET ${api}/merge_requests/34/notes`]: {
      body: [
        { id: 10, system: true, author: { username: "sari", id: 5 }, body: "added 1 commit", created_at: "2026-01-05T09:00:00Z" },
        { id: 11, system: false, author: { username: "sari", id: 5 }, body: "/bakulreview", created_at: "2026-01-05T09:01:00Z" },
      ],
    },
    [`GET ${api}/merge_requests/34`]: {
      body: { iid: 34, title: "Add refunds", description: "desc", web_url: "https://gitlab.com/acme/group/api/-/merge_requests/34", author: { username: "bima" }, source_branch: "feat/refunds", target_branch: "develop", sha: "def", state: "opened", updated_at: "2026-01-05T09:00:00Z" },
    },
    [`GET ${api}/members/all/5`]: { body: { state: "active", access_level: 30 } },
    [`GET ${api}/members/all/6`]: { body: { state: "active", access_level: 20 } },
  });
  const host = createGitLabHost({ repo: "acme/group/api", baseUrl: "https://gitlab.com", token: "test-token", fetchImpl });

  const pull = await host.getPull(34);
  assert.deepEqual({ ref: pull.ref, state: pull.state, headSha: pull.headSha, author: pull.author }, { ref: "!34", state: "open", headSha: "def", author: "bima" });

  const comments = await host.listComments(34);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].url, "https://gitlab.com/acme/group/api/-/merge_requests/34#note_11");
  assert.equal(await host.isMember(comments[0]), true);
  assert.equal(await host.isMember({ authorId: 6 }), false);
  assert.equal(await host.isMember({ authorId: 7 }), false);
  assert.equal(await host.isMember({ authorId: null }), false);
  assert.equal(calls[0].headers["PRIVATE-TOKEN"], "test-token");

  const before = calls.length;
  await host.isMember(comments[0]);
  assert.equal(calls.length, before, "membership is cached");
});

test("GitLab: merging pins the reviewed commit and reports refusals", async () => {
  const api = "https://gitlab.com/api/v4/projects/acme%2Fapi";
  const ok = fakeFetch({ [`PUT ${api}/merge_requests/34/merge`]: { body: { state: "merged", merge_commit_sha: "merged2" } } });
  const host = createGitLabHost({ repo: "acme/api", baseUrl: "https://gitlab.com", token: "t", fetchImpl: ok.fetchImpl });
  assert.deepEqual(await host.merge(34, { sha: "def", method: "squash" }), { ok: true, sha: "merged2" });
  assert.deepEqual(ok.calls[0].body, { sha: "def", squash: true });

  const moved = fakeFetch({ [`PUT ${api}/merge_requests/34/merge`]: { status: 409, body: { message: "SHA does not match HEAD of source branch" } } });
  const refused = createGitLabHost({ repo: "acme/api", baseUrl: "https://gitlab.com", token: "t", fetchImpl: moved.fetchImpl });
  assert.deepEqual(await refused.merge(34, { sha: "def", method: "merge" }), { ok: false, error: "SHA does not match HEAD of source branch" });
});
