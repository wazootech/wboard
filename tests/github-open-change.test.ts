import { expect, test } from "bun:test";
import type { Fetch } from "@/core/fetch.ts";
import { githubChangeOpener, githubPushUrl } from "@/github/open-change.ts";
import { offlineDirectory } from "@/github/review-source.ts";

const pull = (number: number, state = "open", from = "acme/app", base = "trunk", ref = "wboard-7") => ({
  number,
  html_url: `https://github.com/acme/app/pull/${number}`,
  state,
  base: { ref: base },
  head: { ref, sha: `sha${number}`, repo: { full_name: from } },
});

/** world is an opener over a fake GitHub that answers each listing with the next of `lists` and a POST with `post`. */
async function world(lists: unknown[], post: () => Response = () => Response.json(pull(9))) {
  const asked: { method: string; url: string; body?: unknown; auth: unknown }[] = [];
  const fetch: Fetch = async (url, init) => {
    const headers = init?.headers as Record<string, string>;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    asked.push({
      method,
      url: String(url).replace("https://api.github.com/repos/", ""),
      body,
      auth: headers.authorization,
    });
    if (method === "POST") return post();
    if (String(url).includes("/pulls?")) return Response.json(lists.length ? lists.shift() : []);
    return Response.json({ default_branch: "trunk" });
  };
  const directory = offlineDirectory();
  const opener = githubChangeOpener({ token: "t", fetch, directory });
  const repo = (await directory.resolve("acme/app"))!;
  return { opener, repo, asked };
}

const text = { branch: "wboard-7", title: "a title", body: "a body" };

test("only a github.com remote of the same repository may be pushed to", () => {
  for (const url of [
    "https://github.com/acme/app",
    "https://github.com/Acme/App.git",
    "https://someone@github.com/acme/app.git",
    "git@github.com:acme/app.git",
    "ssh://git@github.com/acme/app",
    "ssh://git@github.com:22/acme/app.git",
  ])
    expect(githubPushUrl("acme/app", url)).toBe(url);
  for (const url of [
    "https://github.com/acme/other",
    "https://github.com/evil/app",
    "https://github.com.evil.test/acme/app",
    "https://evil.test/github.com/acme/app",
    "http://github.com/acme/app",
    "git@evil.test:acme/app",
    "ext::sh -c id",
    "https://github.com/acme/app?x=1",
    "--upload-pack=x",
    "/tmp/acme/app",
    "",
  ])
    expect(githubPushUrl("acme/app", url)).toBeUndefined();
});

test("a branch's pull requests are its own repository's, open or not", async () => {
  const { opener, repo, asked } = await world([[pull(3, "closed"), pull(4), pull(5, "open", "acme/fork")]]);
  expect(await opener.findFrom(repo, "wboard-7")).toEqual([
    { id: "3", url: "https://github.com/acme/app/pull/3", open: false, head: "sha3" },
    { id: "4", url: "https://github.com/acme/app/pull/4", open: true, head: "sha4" },
  ]);
  expect(asked).toMatchObject([
    { method: "GET", url: "acme/app/pulls?head=acme%3Awboard-7&state=all&per_page=100", auth: "bearer t" },
    { method: "GET", url: "acme/app" },
  ]);
});

test("a pull request is opened into the default branch", async () => {
  const { opener, repo, asked } = await world([]);
  expect(await opener.openFrom(repo, text)).toMatchObject({ id: "9", open: true });
  expect(asked.at(-1)).toMatchObject({
    method: "POST",
    url: "acme/app/pulls",
    body: { title: "a title", body: "a body", head: "wboard-7", base: "trunk" },
  });
});

test("the default branch is never opened from", async () => {
  const { opener, repo, asked } = await world([]);
  await expect(opener.openFrom(repo, { ...text, branch: "trunk" })).rejects.toThrow("no base branch");
  expect(asked.every((one) => one.method === "GET")).toBe(true);
});

test("a refused or lost request answers the pull request that is open, and throws without one", async () => {
  const refused = () => new Response("{}", { status: 422 });
  const there = await world([[pull(4)]], refused);
  expect(await there.opener.openFrom(there.repo, text)).toMatchObject({ id: "4" });
  const lost = await world([[pull(6)]], () => {
    throw new TypeError("network");
  });
  expect(await lost.opener.openFrom(lost.repo, text)).toMatchObject({ id: "6" });
  const none = await world([[pull(4, "closed")]], refused);
  await expect(none.opener.openFrom(none.repo, text)).rejects.toThrow("HTTP 422");
});

test("one into another base, or from another branch, is not the branch's", async () => {
  const other = [pull(3, "open", "acme/app", "release"), pull(4, "open", "acme/app", "trunk", "wboard-70")];
  const { opener, repo } = await world([other]);
  expect(await opener.findFrom(repo, "wboard-7")).toEqual([]);
});

test("an answer that cannot be read throws, and never counts as no pull request", async () => {
  const none = await world([{ message: "nope" }]);
  await expect(none.opener.findFrom(none.repo, "wboard-7")).rejects.toThrow("cannot read");
  for (const broken of [{ number: "4" }, { html_url: 4 }, { head: { ...pull(4).head, sha: undefined } }]) {
    const { opener, repo } = await world([[{ ...pull(4), ...broken }]]);
    await expect(opener.findFrom(repo, "wboard-7")).rejects.toThrow("cannot read");
  }
  const made = await world([], () => Response.json(null));
  await expect(made.opener.openFrom(made.repo, text)).rejects.toThrow("cannot read");
  const directory = offlineDirectory();
  const fetch: Fetch = async (url) => Response.json(String(url).includes("/pulls?") ? [] : {});
  const unnamed = githubChangeOpener({ token: "t", fetch, directory });
  const repo = (await directory.resolve("acme/app"))!;
  await expect(unnamed.findFrom(repo, "wboard-7")).rejects.toThrow("which branch is the default");
});
