import { expect, test } from "bun:test";
import { testSettings } from "./fixtures/review-settings.ts";

test("a repository named by a reader is the same one the settings name (#365)", async () => {
  const settings = testSettings(async () => new Response("", { status: 404 }));
  const { directory } = await settings.reader("app");
  const read = (await directory.resolve("acme/app"))!;
  const merged = (await settings.directory.resolve("acme/app"))!;
  expect(read).toEqual(merged);
  expect(settings.directory.locatorOf(read)).toBe("acme/app");
});
