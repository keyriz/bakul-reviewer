import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DEFAULT_COMMANDS } from "./protocol.js";

export class ConfigError extends Error {}

export const SEVERITIES = Object.freeze(["critical", "high", "medium", "low", "nit"]);
export const HOSTS = Object.freeze(["github", "gitlab"]);
export const BAKUL_HOME = process.env.BAKUL_HOME || path.join(os.homedir(), ".bakul");

const DEFAULT_BASE_URL = { github: "https://github.com", gitlab: "https://gitlab.com" };
const DEFAULT_TOKEN_ENV = { github: "GITHUB_TOKEN", gitlab: "GITLAB_TOKEN" };
const MERGE_METHODS = ["merge", "squash", "rebase"];
const COMMAND_RE = /^\/[a-z][a-z0-9_-]{2,40}$/i;

export const DEFAULTS = Object.freeze({
  commands: DEFAULT_COMMANDS,
  requesters: "members",
  maintainers: [],
  protectedBranches: ["main", "master", "production", "release/*"],
  merge: { auto: true, method: "merge", blockOn: ["critical", "high", "medium"] },
  engine: { command: "claude", model: null, timeoutMinutes: 20, maxBudgetUsd: null, maxDiffBytes: 400_000 },
  deploy: {},
  pollSeconds: 30,
  historyDays: 14,
  port: 4517,
});

/** Where to look for the config file when `--config` is not given. */
export function findConfigFile(explicit, cwd = process.cwd()) {
  if (explicit) return path.resolve(cwd, explicit);
  const candidates = [path.join(cwd, "bakul.config.json"), path.join(BAKUL_HOME, "config.json")];
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}

function fail(message) {
  throw new ConfigError(message);
}

function stringList(value, name) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    fail(`"${name}" must be a list of non-empty strings.`);
  }
  return value.map((item) => item.trim());
}

function positiveNumber(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail(`"${name}" must be a positive number.`);
  return value;
}

function normalizeRepo(entry, index, env) {
  const where = `repos[${index}]`;
  if (!entry || typeof entry !== "object") fail(`${where} must be an object like { "host": "github", "repo": "owner/name" }.`);
  if (!HOSTS.includes(entry.host)) fail(`${where}.host must be one of: ${HOSTS.join(", ")}.`);
  if (typeof entry.repo !== "string" || !/^[\w.-]+(\/[\w.-]+)+$/.test(entry.repo)) {
    fail(`${where}.repo must look like "owner/name" (GitLab subgroups are fine: "group/sub/project").`);
  }
  if (entry.host === "github" && entry.repo.split("/").length !== 2) fail(`${where}.repo must be "owner/name" for GitHub.`);

  const baseUrl = (entry.baseUrl ?? DEFAULT_BASE_URL[entry.host]).replace(/\/+$/, "");
  if (!/^https:\/\//.test(baseUrl)) fail(`${where}.baseUrl must start with https://`);

  // Tokens are only ever read from the environment, never from the config file.
  if ("token" in entry) fail(`${where}.token is not allowed. Put the token in the environment and name it with "tokenEnv".`);
  const tokenEnv = entry.tokenEnv ?? DEFAULT_TOKEN_ENV[entry.host];
  return { host: entry.host, repo: entry.repo, baseUrl, tokenEnv, token: env[tokenEnv] || null };
}

/** Validate raw config and fill in defaults. Pure: pass `env` explicitly in tests. */
export function normalizeConfig(raw, env = process.env) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("The config must be a JSON object.");
  if (!Array.isArray(raw.repos) || raw.repos.length === 0) fail(`"repos" must list at least one repository.`);

  const repos = raw.repos.map((entry, index) => normalizeRepo(entry, index, env));
  const keys = repos.map((r) => `${r.host}:${r.baseUrl}/${r.repo}`.toLowerCase());
  if (new Set(keys).size !== keys.length) fail(`"repos" lists the same repository twice.`);

  const commands = { ...DEFAULTS.commands, ...(raw.commands ?? {}) };
  for (const [name, command] of Object.entries(commands)) {
    if (!(name in DEFAULTS.commands)) fail(`Unknown command "${name}". Known: ${Object.keys(DEFAULTS.commands).join(", ")}.`);
    if (typeof command !== "string" || !COMMAND_RE.test(command)) fail(`commands.${name} must look like "/bakulreview" (one word, no spaces).`);
  }
  if (commands.review.toLowerCase() === commands.approve.toLowerCase()) fail("commands.review and commands.approve must differ.");

  const requesters = raw.requesters ?? DEFAULTS.requesters;
  if (requesters !== "members" && requesters !== "anyone") stringList(requesters, "requesters");

  const merge = { ...DEFAULTS.merge, ...(raw.merge ?? {}) };
  if (typeof merge.auto !== "boolean") fail(`"merge.auto" must be true or false.`);
  if (!MERGE_METHODS.includes(merge.method)) fail(`"merge.method" must be one of: ${MERGE_METHODS.join(", ")}.`);
  stringList(merge.blockOn, "merge.blockOn");
  const unknown = merge.blockOn.filter((s) => !SEVERITIES.includes(s));
  if (unknown.length) fail(`"merge.blockOn" has unknown severities: ${unknown.join(", ")}. Known: ${SEVERITIES.join(", ")}.`);
  if (!merge.blockOn.includes("critical")) fail(`"merge.blockOn" must include "critical".`);

  const engine = { ...DEFAULTS.engine, ...(raw.engine ?? {}) };
  if (typeof engine.command !== "string" || !engine.command.trim()) fail(`"engine.command" must be the Claude Code executable name or path.`);
  positiveNumber(engine.timeoutMinutes, "engine.timeoutMinutes");
  positiveNumber(engine.maxDiffBytes, "engine.maxDiffBytes");
  if (engine.maxBudgetUsd !== null) positiveNumber(engine.maxBudgetUsd, "engine.maxBudgetUsd");
  if (engine.model !== null && typeof engine.model !== "string") fail(`"engine.model" must be a model name or null.`);

  const deploy = raw.deploy ?? DEFAULTS.deploy;
  if (!deploy || typeof deploy !== "object" || Array.isArray(deploy)) fail(`"deploy" must map a branch name to a shell command.`);
  for (const [branch, command] of Object.entries(deploy)) {
    if (typeof command !== "string" || !command.trim()) fail(`deploy["${branch}"] must be a non-empty shell command.`);
  }

  const port = raw.port ?? DEFAULTS.port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail(`"port" must be an integer between 1024 and 65535.`);

  return {
    repos,
    commands,
    requesters: requesters === "members" || requesters === "anyone" ? requesters : requesters.map((r) => r.toLowerCase()),
    maintainers: stringList(raw.maintainers ?? DEFAULTS.maintainers, "maintainers").map((m) => m.toLowerCase()),
    protectedBranches: stringList(raw.protectedBranches ?? DEFAULTS.protectedBranches, "protectedBranches"),
    merge,
    engine,
    deploy,
    pollSeconds: Math.max(10, positiveNumber(raw.pollSeconds ?? DEFAULTS.pollSeconds, "pollSeconds")),
    historyDays: positiveNumber(raw.historyDays ?? DEFAULTS.historyDays, "historyDays"),
    port,
    workDir: path.resolve(raw.workDir ?? path.join(BAKUL_HOME, "work")),
  };
}

/** Load `.env` next to the config (if any), then read and validate the config file. */
export function loadConfig(explicitPath, { cwd = process.cwd(), env = process.env } = {}) {
  const file = findConfigFile(explicitPath, cwd);
  if (!file) {
    fail(`No config found. Create one with "bakul init", or pass --config <file>. Looked for bakul.config.json here and in ${BAKUL_HOME}.`);
  }
  if (!fs.existsSync(file)) fail(`Config file not found: ${file}`);

  const envFile = path.join(path.dirname(file), ".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    fail(`Config file is not valid JSON (${file}): ${err.message}`);
  }
  return { file, config: normalizeConfig(raw, env) };
}
