import { writeFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { GitHubApp, newAppCache } from "@/github/app-token.ts";
import { fakeApp, testKeys } from "./fixtures/fake-app.ts";
import { digest, recordGate, recordSeal, recordWaiver, type Scenario } from "./fixtures/gate-record.ts";
import { ANSWERS, failing, MIDWAY, STATES, TARGETS } from "./fixtures/gate-scenarios.ts";
import { CREDENTIALS, MERGING } from "./fixtures/review-acting.ts";

// What the gate does for a wide table of GitHub answers (#365): the outcome and reason, and a digest of every request
// (method, URL, accept header, token), what is stored and what is logged. It was recorded before the gate's reads moved
// behind the source-control contract. Set WBOARD_RECORD to a path to write the full records and compare two trees.

const SECRETS = /read-token|merge-token|fix-token|gh-ada|ghs_\d/;
const full: string[] = [];

async function table(rows: [string, () => Promise<{ end: string; full: string }>][]): Promise<string[]> {
  const out: string[] = [];
  for (const [name, row] of rows) {
    const got = await row();
    const said = got.full.split("\n").filter((line) => !/^(GET|PUT|POST) https:/.test(line));
    expect(said.filter((line) => SECRETS.test(line))).toEqual([]);
    full.push(`##### ${name}\n${got.full}`);
    out.push(`${name} | ${got.end} | ${digest(got.full)}`);
  }
  if (process.env.WBOARD_RECORD) writeFileSync(process.env.WBOARD_RECORD, full.join("\n"));
  return out;
}

const gate = (name: string, scenario: Scenario): [string, () => ReturnType<typeof recordGate>] => [
  name,
  () => recordGate(scenario),
];

test("the gate answers each state of the pull request as before", async () => {
  const rows = Object.entries(STATES).map(([name, scenario]) => gate(name, scenario));
  for (const [name, make] of Object.entries(MIDWAY)) rows.push(gate(name, make()));
  const iterate = ["green and mergeable", "moved head, same patch", "cut file list", "closed", "checks red"];
  for (const name of iterate) rows.push(gate(`iterate: ${name}`, { ...STATES[name], verdict: "iterate" }));
  expect(await table(rows)).toMatchSnapshot();
});

test("the gate answers each failed request as before, when acting and when a review starts", async () => {
  const rows = [];
  for (const target of Object.keys(TARGETS))
    for (const answer of Object.keys(ANSWERS)) {
      const fault = failing(target, answer);
      const scenario: Scenario = { act: fault };
      if (target === "base") scenario.after = { branch: { commit: { sha: "f".repeat(40) } } };
      if (target === "tree") Object.assign(scenario, { before: STATES["pure rename"]!.before });
      rows.push(gate(`act: ${target} ${answer}`, scenario));
      if (["pull", "issue", "files", "diff", "branch", "tree"].includes(target))
        rows.push(gate(`start: ${target} ${answer}`, { ...scenario, act: undefined, start: fault }));
    }
  expect(await table(rows)).toMatchSnapshot();
}, 120_000);

test("each read keeps its token", async () => {
  const app = () =>
    new GitHubApp({ appId: "1", privateKey: testKeys().pkcs8, fetch: fakeApp().fetcher }, newAppCache());
  const moved = STATES["moved head, same patch"]!;
  const rows = [
    gate("merge credential", { ...moved, settings: { policy: MERGING, ...CREDENTIALS } }),
    gate("merge credential and read token", { ...moved }),
    gate("no credential", { ...moved, settings: { policy: MERGING } }),
    gate("read token only", { ...moved, settings: { policy: MERGING, token: "read-token" } }),
    gate("App", { ...moved, settings: { policy: MERGING, ...CREDENTIALS, token: "read-token", app: app() } }),
  ];
  expect(await table(rows)).toMatchSnapshot();
});

test("a run's seal is captured as before", async () => {
  const files = [{ filename: "src/x.ts", status: "modified", sha: "e".repeat(40) }];
  const rows: [string, () => ReturnType<typeof recordSeal>][] = [["captured", () => recordSeal({ files })]];
  for (const answer of Object.keys(ANSWERS))
    for (const target of ["pull", "diff", "tree"])
      rows.push([`${target} ${answer}`, () => recordSeal({ files }, failing(target, answer))]);
  expect(await table(rows)).toMatchSnapshot();
});

test("a waiver reads the live patch as before", async () => {
  const waiver: Record<string, (url: URL, accept: string) => boolean> = {
    pull: (url) => url.pathname.endsWith("/pulls/5"),
    files: TARGETS.files as (url: URL) => boolean,
    diff: (_, accept) => accept.endsWith(".diff"),
  };
  const rows: [string, () => ReturnType<typeof recordWaiver>][] = [["read", () => recordWaiver()]];
  for (const [target, matches] of Object.entries(waiver))
    for (const [name, answer] of Object.entries(ANSWERS))
      rows.push([
        `${target} ${name}`,
        () => recordWaiver((url, accept) => (matches(url, accept) ? answer() : undefined)),
      ]);
  expect(await table(rows)).toMatchSnapshot();
});
