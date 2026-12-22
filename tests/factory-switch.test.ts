import { expect, test } from "bun:test";
import { dashboard } from "@/hosted/dashboard.ts";
import { BOARD, waiverWorld } from "./fixtures/waiver-world.ts";

test("only WBOARD_FACTORY=on reads a repository's factory for its roles (#365)", async () => {
  const w = await waiverWorld();
  const headers = { cookie: await w.cookie() };
  const path = "/api/roles";
  const reads = async (factory?: string) => {
    w.gh.urls.length = 0;
    const request = new Request(`${BOARD}${path}?task=acme%2Fapp%231`, { headers });
    await dashboard("acme", request, path, { ...w.deps, factory });
    return w.gh.urls.filter((url) => url.startsWith("/repos/acme/app"));
  };
  for (const off of [undefined, "off", "true"]) expect(await reads(off)).toEqual([]);
  expect(await reads("on")).not.toEqual([]);
});
