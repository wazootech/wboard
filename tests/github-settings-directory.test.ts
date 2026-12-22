import { expect, test } from "bun:test";
import { GitHubApp, newAppCache } from "@/github/app-token.ts";
import { fakeApp, testKeys } from "./fixtures/fake-app.ts";
import { testSettings } from "./fixtures/review-settings.ts";

const none = async () => new Response("", { status: 404 });
const app = () => new GitHubApp({ appId: "1", privateKey: testKeys().pkcs8, fetch: fakeApp().fetcher }, newAppCache());

test.each([
  ["without the App", () => testSettings(none)],
  ["with the App", () => testSettings(none, { app: app() })],
])("%s, a repository named by a reader is the same one the settings name (#365)", async (_, build) => {
  const settings = build();
  const { directory } = await settings.reader("app");
  const read = (await directory.resolve("acme/app"))!;
  const merged = (await settings.directory.resolve("acme/app"))!;
  expect(read).toEqual(merged);
  expect(settings.directory.locatorOf(read)).toBe("acme/app");
});
