// Preloaded into `wboard` by scripts/check_package.ts: answers api.github.com from memory, so a package check needs
// no network and no token. Anything else goes through the real fetch.
const real = globalThis.fetch;
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const issue = {
  __typename: "Issue",
  number: 1,
  title: "A stub task",
  url: "https://github.com/acme/app/issues/1",
  issueState: "OPEN",
  repository: { nameWithOwner: "acme/app", databaseId: 1 },
  labels: { nodes: [] },
  assignees: { nodes: [] },
};

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname !== "api.github.com") return real(input, init);
  if (url.pathname === "/user") return json({ login: "ada", id: 1 });
  if (url.pathname === "/orgs/acme/members/ada") return new Response(null, { status: 204 });
  if (url.pathname === "/graphql") {
    return json({ data: { search: { nodes: [issue], pageInfo: { hasNextPage: false, endCursor: null } } } });
  }
  return json({ assignees: [] });
};
