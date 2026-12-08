/**
 * The local dashboard server.
 *
 * It only listens on 127.0.0.1. Reading state is open to the local machine; anything that
 * writes (asking for a review) needs a random token that exists only inside the dashboard
 * page itself. A website open in another tab cannot read that page, so it cannot get the
 * token, and requests with a foreign Host or Origin are refused outright.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { RequestError } from "./reviewer.js";

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const MAX_BODY_BYTES = 4096;
const MAX_DRAIN_BYTES = 1024 * 1024;
const STATIC_FILES = { "/markdown.js": "text/javascript; charset=utf-8" };
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'";

export class ServerError extends Error {}

export async function startServer({ reviewer, config, hosts, port, demo = false, reviewing = true }) {
  const token = crypto.randomBytes(24).toString("hex");
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([...allowedHosts].map((host) => `http://${host}`));

  function sendJson(res, status, body) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify(body));
  }

  function hasToken(req) {
    const given = Buffer.from(String(req.headers["x-bakul-token"] ?? ""));
    const expected = Buffer.from(token);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size <= MAX_BODY_BYTES) return chunks.push(chunk);
        // Answer with a clear error, and let the rest drain unread (up to a hard cap).
        chunks.length = 0;
        reject(new RequestError("The request body is too large."));
        if (size > MAX_DRAIN_BYTES) req.destroy();
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  function publicState() {
    const state = reviewer.getState();
    return {
      ok: true,
      demo,
      reviewing,
      now: Date.now(),
      fetchedAt: state.fetchedAt,
      errors: state.errors,
      commands: config.commands,
      repos: hosts.map((host) => ({ key: host.key, kind: host.kind, repo: host.repo, url: host.webUrl, account: state.accounts[host.key] ?? null })),
      runs: state.runs,
    };
  }

  async function handleRequestReview(req, res) {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) return sendJson(res, 403, { ok: false, error: "Origin not allowed." });
    if (!hasToken(req)) return sendJson(res, 403, { ok: false, error: "Missing or wrong token." });
    try {
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch (err) {
        if (err instanceof RequestError) throw err;
        throw new RequestError('The body must be JSON like { "url": "..." }.');
      }
      const posted = await reviewer.requestReview(String(body?.url ?? ""));
      reviewer.tick().catch(() => {});
      sendJson(res, 200, { ok: true, ...posted });
    } catch (err) {
      sendJson(res, err instanceof RequestError ? 400 : 502, { ok: false, error: err.message });
    }
  }

  const server = http.createServer(async (req, res) => {
    // Refuse foreign Host headers, which blocks DNS rebinding.
    if (!allowedHosts.has(req.headers.host)) return sendJson(res, 403, { ok: false, error: "Host not allowed." });
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": CSP,
      });
      return res.end(fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8").replace("__BAKUL_TOKEN__", token));
    }
    if (req.method === "GET" && STATIC_FILES[url.pathname]) {
      res.writeHead(200, { "Content-Type": STATIC_FILES[url.pathname], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      return res.end(fs.readFileSync(path.join(PUBLIC_DIR, url.pathname)));
    }
    if (req.method === "GET" && url.pathname === "/api/health") return sendJson(res, 200, { ok: true, app: "bakul-reviewer", demo });
    if (req.method === "GET" && url.pathname === "/api/state") return sendJson(res, 200, publicState());
    if (req.method === "POST" && url.pathname === "/api/request") return handleRequestReview(req, res);
    return sendJson(res, 404, { ok: false, error: "Not found." });
  });

  await new Promise((resolve, reject) => {
    server.once("error", (err) => {
      reject(err.code === "EADDRINUSE" ? new ServerError(`Port ${port} is in use. Is bakul already running? Try --port <number>.`) : err);
    });
    server.listen(port, "127.0.0.1", resolve);
  });

  return {
    url: `http://127.0.0.1:${port}`,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
