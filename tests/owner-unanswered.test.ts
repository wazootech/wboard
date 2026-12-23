import { expect, test } from "bun:test";
import { GitHubUnavailable } from "@/presence/unavailable.ts";
import type { Actions } from "@/web/actions.ts";
import { handleAction } from "@/web/actions.ts";

const fails = async (): Promise<never> => {
  throw new GitHubUnavailable("GitHub did not answer.", 503);
};
const refused = async (): Promise<never> => {
  throw new GitHubUnavailable("Members permission.", 403);
};

const post = (path: string, body: object) =>
  new Request(`https://board.test${path}`, {
    method: "POST",
    headers: { "x-wboard-token": "t", "content-type": "application/json", origin: "https://board.test" },
    body: JSON.stringify(body),
  });

test.each([
  [503, fails],
  [403, refused],
])("a change whose owner check gets no answer says %i, not 502", async (status, check) => {
  const actions = {
    token: "t",
    start: check,
    runs: { recapture: check },
    delegations: { retract: check },
  } as unknown as Actions;
  const requests = [
    post("/api/runs/ws_1/recapture", {}),
    post("/api/delegations/dlg_1/retract", { reason: "done" }),
    post("/api/start", { runner: "m1", task: "acme/app#1", harness: "h" }),
  ];
  for (const request of requests) expect((await handleAction(request, actions))!.status).toBe(status);
});
