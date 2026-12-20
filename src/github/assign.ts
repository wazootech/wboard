import type { Fetch } from "@/core/fetch.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { SourceWriter } from "@/core/scm/provider.ts";

/** AssignDeps are what GitHub assigning needs: the credential, the transport, and the way back to `owner/repo`. */
export interface AssignDeps {
  token: string;
  directory: RepoDirectory;
  fetch?: Fetch;
}

const TIMEOUT_MS = 10_000;

/** githubAssign assigns an issue by login over REST, doing nothing when `onlyIfFree` and someone already holds it. */
export function githubAssign(deps: AssignDeps): SourceWriter["assign"] {
  const send = deps.fetch ?? fetch;
  const headers = {
    authorization: `bearer ${deps.token}`,
    accept: "application/vnd.github+json",
    "user-agent": "wboard",
  };
  return async (request) => {
    const locator = deps.directory.locatorOf(request.item.repo);
    const name = locator ? `${locator}#${request.item.id}` : `item ${request.item.id}`;
    try {
      return await run(request, locator, name);
    } catch (error) {
      const reason = error instanceof Error ? error.name : "error";
      return { ok: false, refusal: "unavailable", detail: `could not assign ${name} (${reason})` };
    }
  };
  async function run(
    request: Parameters<SourceWriter["assign"]>[0],
    locator: string | undefined,
    name: string,
  ): ReturnType<SourceWriter["assign"]> {
    const as = { account: request.account, handle: request.handle };
    if (!locator)
      return { ok: false, refusal: "unavailable", detail: `could not read ${name} to assign it (no repository)` };
    const base = `https://api.github.com/repos/${locator}/issues/${request.item.id}`;
    if (request.onlyIfFree) {
      const issue = await send(base, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!issue.ok) {
        return {
          ok: false,
          refusal: "unavailable",
          detail: `could not read ${name} to assign it (HTTP ${issue.status})`,
        };
      }
      const { assignees } = (await issue.json()) as { assignees?: unknown[] };
      if (Array.isArray(assignees) && assignees.length > 0) return { ok: true, value: { assigned: false }, as };
    }
    const result = await send(`${base}/assignees`, {
      method: "POST",
      headers,
      body: JSON.stringify({ assignees: [request.handle] }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!result.ok) {
      const refusal = result.status === 401 || result.status === 403 ? "not_granted" : "unavailable";
      return { ok: false, refusal, detail: `could not assign ${name} (HTTP ${result.status})` };
    }
    const reply = (await result.json().catch(() => undefined)) as { assignees?: { login?: unknown }[] } | undefined;
    const held = reply?.assignees?.some((a) => String(a.login).toLowerCase() === request.handle.toLowerCase());
    if (Array.isArray(reply?.assignees) && !held) {
      return { ok: false, refusal: "not_granted", detail: `could not assign ${name} (not assigned)` };
    }
    return { ok: true, value: { assigned: true }, as };
  }
}
