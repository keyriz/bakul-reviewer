/** Small JSON-over-HTTP helper shared by the git host adapters. No dependencies. */

export class HostError extends Error {
  constructor(message, { status = 0, body = null } = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

const TIMEOUT_MS = 30_000;

/**
 * @returns { status, data, headers } for 2xx responses; throws HostError otherwise.
 * The error message never includes request headers, so tokens cannot leak into logs or comments.
 */
export async function requestJson(url, { method = "GET", headers = {}, body, fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: { "User-Agent": "bakul-reviewer", ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new HostError(`Network error calling ${new URL(url).host}: ${err.message}`);
  }

  const raw = await response.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }

  if (!response.ok) {
    const detail = data?.message ?? data?.error ?? raw.slice(0, 200);
    const text = typeof detail === "string" ? detail : JSON.stringify(detail);
    throw new HostError(`${new URL(url).host} answered ${response.status}: ${text}`, { status: response.status, body: data });
  }
  return { status: response.status, data, headers: response.headers };
}

/** Follow `page` based pagination until a page comes back short, `keepGoing` says stop, or the cap is hit. */
export async function paginate(fetchPage, { perPage, maxPages = 10, keepGoing = () => true }) {
  const items = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = await fetchPage(page);
    items.push(...batch);
    if (batch.length < perPage || !keepGoing(batch)) break;
  }
  return items;
}
