import assert from "node:assert/strict";
import { test } from "node:test";

import { ConfigError, normalizeConfig } from "../src/config.js";

const minimal = { repos: [{ host: "github", repo: "acme/shop" }] };

test("a minimal config gets safe defaults", () => {
  const config = normalizeConfig(minimal, {});
  assert.equal(config.requesters, "members");
  assert.equal(config.commands.review, "/bakulreview");
  assert.deepEqual(config.merge.blockOn, ["critical", "high", "medium"]);
  assert.ok(config.protectedBranches.includes("main"));
  assert.equal(config.repos[0].baseUrl, "https://github.com");
  assert.equal(config.repos[0].token, null);
});

test("tokens come from the environment, never from the file", () => {
  const config = normalizeConfig(
    { repos: [{ host: "github", repo: "acme/shop" }, { host: "gitlab", repo: "acme/group/api", tokenEnv: "ACME_GITLAB" }] },
    { GITHUB_TOKEN: "gh-test", ACME_GITLAB: "gl-test" },
  );
  assert.equal(config.repos[0].token, "gh-test");
  assert.equal(config.repos[1].token, "gl-test");
  assert.throws(() => normalizeConfig({ repos: [{ host: "github", repo: "acme/shop", token: "oops" }] }, {}), /token is not allowed/);
});

test("invalid repositories are rejected with a clear message", () => {
  assert.throws(() => normalizeConfig({}, {}), ConfigError);
  assert.throws(() => normalizeConfig({ repos: [] }, {}), /at least one repository/);
  assert.throws(() => normalizeConfig({ repos: [{ host: "bitbucket", repo: "a/b" }] }, {}), /host must be one of/);
  assert.throws(() => normalizeConfig({ repos: [{ host: "github", repo: "just-a-name" }] }, {}), /owner\/name/);
  assert.throws(() => normalizeConfig({ repos: [{ host: "github", repo: "a/b/c" }] }, {}), /for GitHub/);
  assert.throws(() => normalizeConfig({ repos: [{ host: "gitlab", repo: "a/b", baseUrl: "http://gitlab.local" }] }, {}), /https/);
  assert.throws(() => normalizeConfig({ repos: [minimal.repos[0], { host: "github", repo: "ACME/Shop" }] }, {}), /twice/);
});

test("critical findings can never be allowed through", () => {
  assert.throws(() => normalizeConfig({ ...minimal, merge: { blockOn: ["high"] } }, {}), /must include "critical"/);
  assert.throws(() => normalizeConfig({ ...minimal, merge: { blockOn: ["critical", "scary"] } }, {}), /unknown severities/);
});

test("commands must be single slash words and must differ", () => {
  assert.throws(() => normalizeConfig({ ...minimal, commands: { review: "/bakul review" } }, {}), /one word/);
  assert.throws(() => normalizeConfig({ ...minimal, commands: { review: "/same", approve: "/SAME" } }, {}), /must differ/);
  assert.throws(() => normalizeConfig({ ...minimal, commands: { deploy: "/ship" } }, {}), /Unknown command/);
});

test("names are compared case-insensitively and polling has a floor", () => {
  const config = normalizeConfig({ ...minimal, requesters: ["Sari"], maintainers: ["Bima"], pollSeconds: 1 }, {});
  assert.deepEqual(config.requesters, ["sari"]);
  assert.deepEqual(config.maintainers, ["bima"]);
  assert.equal(config.pollSeconds, 10);
});

test("the example config is valid", async () => {
  const { readFile } = await import("node:fs/promises");
  const raw = JSON.parse(await readFile(new URL("../bakul.config.example.json", import.meta.url), "utf8"));
  assert.doesNotThrow(() => normalizeConfig(raw, {}));
});
