import { expect, test } from "bun:test";
import { BASE_SHA, waiverWorld } from "./fixtures/waiver-world.ts";

test("a waiver's changed files are compared with the pull request's base, not another commit (#326)", async () => {
  const w = await waiverWorld();
  expect((await w.send("settlement-waiver")).status).toBe(200);
  expect(w.gh.urls.filter((url) => url.endsWith("?per_page=1"))).toEqual([
    `/repos/acme/app/compare/${BASE_SHA}...${w.gh.head}?per_page=1`,
  ]);
});
