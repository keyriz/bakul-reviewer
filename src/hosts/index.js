/**
 * Git host adapters. Both speak the same small interface, so the rest of the code never
 * needs to know whether it is talking to GitHub or GitLab:
 *
 *   key, repo, webUrl
 *   whoami()                      -> login of the reviewer account
 *   listPulls(sinceMs)            -> pull requests updated since then
 *   getPull(number)               -> one pull request
 *   listComments(number)          -> [{ id, author, authorId, memberHint, body, createdAt, url }]
 *   isMember(comment)             -> whether that comment's author belongs to the repository
 *   postComment(number, body)     -> { id, url }
 *   merge(number, { sha, method }) -> { ok, sha } | { ok: false, error }
 *   gitSource(number)             -> { url, ref, authHeader } for fetching the code
 */

import { createGitHubHost } from "./github.js";
import { createGitLabHost } from "./gitlab.js";

const FACTORIES = { github: createGitHubHost, gitlab: createGitLabHost };

export function createHost(repoConfig, { fetchImpl } = {}) {
  return FACTORIES[repoConfig.host]({ ...repoConfig, fetchImpl });
}

/**
 * Parse a pull request / merge request URL.
 *   https://github.com/owner/name/pull/12
 *   https://gitlab.com/group/sub/project/-/merge_requests/34
 * @returns { host, baseUrl, repo, number } or null
 */
export function parsePullUrl(input) {
  let url;
  try {
    url = new URL(String(input ?? "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const path = url.pathname.replace(/\/+$/, "");

  const gitlab = /^\/(.+?)\/-\/merge_requests\/(\d+)$/.exec(path);
  if (gitlab) return { host: "gitlab", baseUrl: url.origin, repo: gitlab[1], number: Number(gitlab[2]) };

  const github = /^\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(path);
  if (github) return { host: "github", baseUrl: url.origin, repo: github[1], number: Number(github[2]) };

  return null;
}

/** Find the configured repository a parsed URL belongs to (case-insensitive, like the hosts themselves). */
export function matchRepo(parsed, repos) {
  if (!parsed) return null;
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  return repos.find((r) => r.host === parsed.host && same(r.baseUrl, parsed.baseUrl) && same(r.repo, parsed.repo)) ?? null;
}
