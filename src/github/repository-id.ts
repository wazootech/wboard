import type { Fetch } from "@/core/fetch.ts";
import type { ReadFailure, RepositoryIdRead } from "@/core/scm/repository.ts";
import { parseTaskId } from "@/core/task.ts";

/** TIMEOUT_MS is short, since a Start waits for this read and goes on without it. */
const TIMEOUT_MS = 5_000;

const createdAt = (value: unknown): number | null => {
  const at = typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};

/** BODY_BYTES is the most of a 403's body that is read; GitHub's error is far shorter. */
const BODY_BYTES = 4096;

/** message is the error message of a response, or "" when it cannot be read. It is never logged or kept. */
async function message(response: Response): Promise<string> {
  try {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (let read = 0; read < BODY_BYTES;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.length;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    return String((JSON.parse(text) as { message?: unknown }).message);
  } catch {
    return "";
  }
}

/**
 * limited says whether a 403 is GitHub's rate limit, which passes, rather than a refusal. A secondary limit need send
 * no header that says so, only a message.
 */
async function limited(response: Response): Promise<boolean> {
  const { status, headers } = response;
  if (status !== 403) return false;
  if (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0") return true;
  return /rate limit/i.test(await message(response));
}

const REASONS: Partial<Record<number, ReadFailure>> = {
  401: "signed_out",
  403: "forbidden",
  404: "not_visible",
  429: "rate_limited",
  451: "legal",
};

/** failed is a response that was not ok, as a reason and a log detail. */
async function failed(response: Response): Promise<RepositoryIdRead> {
  const passing = await limited(response);
  const reason = passing ? "rate_limited" : (REASONS[response.status] ?? "read_failed");
  return { ok: false, reason, why: `HTTP ${response.status}${passing ? " rate limit" : ""}` };
}

/** unread is a read that got no usable answer. */
const unread = (why: string): RepositoryIdRead => ({ ok: false, reason: "read_failed", why });

/**
 * readRepositoryId asks GitHub for the repository of a work item, as the token's owner. It costs one GET. GitHub
 * redirects a renamed repository's old name, so `name` is the current one and may differ from the one asked for. It
 * never throws, and `why` never holds the token or a repository name.
 */
export async function readRepositoryId(task: string, token: string, fetcher: Fetch): Promise<RepositoryIdRead> {
  const parsed = parseTaskId(task);
  if (!parsed || parsed.repo === "." || parsed.repo === "..") return unread("not a work item");
  try {
    const response = await fetcher(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, {
      headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wboard" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return await failed(response);
    const body = (await response.json()) as { id?: unknown; full_name?: unknown; created_at?: unknown } | null;
    const { id, full_name: name } = body ?? {};
    if (!Number.isSafeInteger(id) || typeof name !== "string") return unread("an unexpected answer");
    return { ok: true, id: String(id), name, providerCreatedAt: createdAt(body?.created_at) };
  } catch {
    return unread("no readable answer");
  }
}
