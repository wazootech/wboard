import { expect, test } from "bun:test";
import { hostedBoard } from "@/hosted/board.ts";
import type { BoardView } from "@/web/server.ts";
import { item, WEB } from "./fixtures/card-world.ts";

test("the hosted board sends the evidence a rename displaced, with its line (#250)", async () => {
  const seal = (runId: string) => ({ runId, state: "settlement_failed", unsettled: [runId], ready: [] });
  const part = { task: "acme/app#7", repo: "repo_1", keys: ['["github","github.com","1"]'], at: 1 };
  const bodies: Record<string, object> = {
    evidence: { data: { [WEB]: seal("ws_new") }, at: { [WEB]: 2 }, parts: [{ ...part, value: seal("ws_old") }] },
  };
  const presence = {
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/internal/")) return Response.json([]);
      const body = bodies[url.search.slice(1)] ?? { data: {} };
      return Response.json({ cursor: 0, inputs: {}, ...body });
    },
  };
  const lines = `${JSON.stringify({ tasks: [item(WEB, "1")], readAt: 1, done: true })}\n`;
  const session = { login: "ada", userId: 42, accessToken: "gh-42", csrf: "c" };
  const deps = { org: "displaced", session, presence, board: { fetch: async () => new Response(lines) } };
  const github = (async () => new Response(Bun.file("wboard.example.yml").stream())) as unknown as typeof fetch;
  const views: BoardView[] = [];
  await hostedBoard({ ...deps, fetch: github } as Parameters<typeof hostedBoard>[0]).stream!((v) => views.push(v));
  expect(views[0]!.offBoard).toMatchObject([{ task: WEB, evidence: { line: "evidence failed: ws_old" } }]);
});
