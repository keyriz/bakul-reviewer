import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { RequestError } from "../src/reviewer.js";
import { ServerError, startServer } from "../src/server.js";

const PORT = 46000 + Math.floor(Math.random() * 3000);
const BASE = `http://127.0.0.1:${PORT}`;
const requested = [];
const reviewer = {
  getState: () => ({ runs: [{ id: "r1", status: "queued" }], fetchedAt: 123, errors: [], accounts: { "github:acme/shop": "bakul-bot" } }),
  async requestReview(url) {
    if (!url.startsWith("https://")) throw new RequestError("That is not a pull request or merge request URL.");
    requested.push(url);
    return { id: "9", url: `${url}#c9`, repo: "acme/shop", number: 12 };
  },
  tick: async () => {},
};
const config = { commands: { review: "/bakulreview", approve: "/bakulapprove" } };
const hosts = [{ key: "github:acme/shop", kind: "github", repo: "acme/shop", webUrl: "https://github.com/acme/shop" }];

let server;
let token;
before(async () => {
  server = await startServer({ reviewer, config, hosts, port: PORT });
  const page = await (await fetch(BASE)).text();
  token = /name="bakul-token" content="([0-9a-f]+)"/.exec(page)?.[1];
});
after(() => server.stop());

const post = (body, headers = {}) =>
  fetch(`${BASE}/api/request`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

/** A raw request, so the Host header can be forged the way a DNS rebinding attack would. */
function rawGet(path, host) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, path, headers: { Host: host } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}

test("the page is served with a fresh token and a strict content security policy", async () => {
  const res = await fetch(BASE);
  const page = await res.text();
  assert.equal(res.status, 200);
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.equal(page.includes("__BAKUL_TOKEN__"), false);
  assert.match(res.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.match((await fetch(`${BASE}/markdown.js`)).headers.get("content-type"), /javascript/);
});

test("state is readable and never contains the token", async () => {
  const res = await fetch(`${BASE}/api/state`);
  const state = await res.json();
  assert.equal(state.ok, true);
  assert.equal(state.reviewing, true);
  assert.equal(state.demo, false);
  assert.deepEqual(state.repos, [{ key: "github:acme/shop", kind: "github", repo: "acme/shop", url: "https://github.com/acme/shop", account: "bakul-bot" }]);
  assert.equal(state.runs.length, 1);
  assert.equal(JSON.stringify(state).includes(token), false);
});

test("requesting a review needs the page token", async () => {
  const url = "https://github.com/acme/shop/pull/12";
  assert.equal((await post({ url })).status, 403);
  assert.equal((await post({ url }, { "X-Bakul-Token": "0".repeat(48) })).status, 403);
  assert.equal(requested.length, 0);

  const ok = await post({ url }, { "X-Bakul-Token": token });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, id: "9", url: `${url}#c9`, repo: "acme/shop", number: 12 });
  assert.deepEqual(requested, [url]);
});

test("a foreign origin or host is refused even with the token", async () => {
  const url = "https://github.com/acme/shop/pull/12";
  const before = requested.length;
  assert.equal((await post({ url }, { "X-Bakul-Token": token, Origin: "https://evil.example" })).status, 403);
  assert.equal(requested.length, before);
  assert.equal(await rawGet("/api/state", "evil.example"), 403);
  assert.equal(await rawGet("/api/state", `localhost:${PORT}`), 200);
});

test("bad input gets a clear 400, unknown paths a 404", async () => {
  const headers = { "X-Bakul-Token": token };
  assert.equal((await post("not json", headers)).status, 400);
  const invalid = await post({ url: "nope" }, headers);
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /not a pull request/);
  assert.equal((await post({ url: "https://x/" + "a".repeat(5000) }, headers)).status, 400);
  assert.equal((await fetch(`${BASE}/api/nothing`)).status, 404);
  assert.equal((await fetch(`${BASE}/../package.json`)).status, 404);
});

test("a second server on the same port fails with a helpful message", async () => {
  await assert.rejects(() => startServer({ reviewer, config, hosts, port: PORT }), ServerError);
});
