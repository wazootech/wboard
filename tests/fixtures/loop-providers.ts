import type { TestSettings } from "./review-settings.ts";
import { absentOf, presentOf, unknownOf } from "@/core/scm/fact.ts";
import { type Forge, newForge, push, tipOf } from "./fake-forge.ts";
import { forgeDirectory, forgeRepoReader, forgeProvider } from "./fake-provider.ts";
import { DIFF, fakeGitHub, FILES, HEAD_SHA, MERGE_SHA } from "./fake-github.ts";
import { githubWriteSide } from "@/github/review-settings.ts";
import { githubProvider } from "@/github/provider.ts";
import type { SourceWriter } from "@/core/scm/provider.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import { PR } from "./review-world.ts";

/** Checks is how a case leaves the head's checks: none, a result, a list the provider will not show, or an outage. */
export type Checks = "absent" | "failed" | "pending" | "unreadable" | "down";

/** LoopProvider is one provider under the core loop, with the changes a case makes to it. */
export interface LoopProvider {
  settings: TestSettings;
  /** link is the pull request the writer reports done. */
  link: string;
  head(): string;
  /** pushAnother changes the patch after the review. */
  pushAnother(): void;
  /** rebase moves the base without touching a covered file, and puts the same patch on it. */
  rebase(): void;
  checks(state: Checks): void;
  unmergeable(): void;
  /** unsure leaves the provider not yet saying whether it can merge. */
  unsure(): void;
  lose(what: "answer" | "merge"): void;
  /** merges is the head each merge asked for. */
  merges(): string[];
  writer: { write: SourceWriter; directory: RepoDirectory };
}

/** onForge is the fake provider. */
export function onForge(over: Parameters<typeof newForge>[0] = {}): LoopProvider & { forge: Forge } {
  // The link is GitHub's shape only because core reads no other yet; see the known gaps in the suite.
  const forge = newForge({ link: PR, ...over });
  const directory = forgeDirectory(forge);
  const provider = forgeProvider(forge);
  return {
    forge,
    settings: { provider, directory, reader: async () => forgeRepoReader(forge, directory) },
    link: forge.link,
    head: () => tipOf(forge, "wboard-7"),
    pushAnother: () => void push(forge, "wboard-7", { "src/x.ts": "export const x = 2;" }),
    rebase: () => {
      const patch = forge.commits[tipOf(forge, "wboard-7")]!.files["src/x.ts"]!;
      forge.branches["wboard-7"] = push(forge, "main", { "docs/other.md": "other" });
      push(forge, "wboard-7", { "src/x.ts": patch });
    },
    checks: (state) => {
      if (state === "down") forge.down = true;
      else
        forge.checks[tipOf(forge, "wboard-7")] =
          state === "unreadable"
            ? unknownOf("forge.test would not show the checks")
            : state === "absent"
              ? absentOf("no checks ran")
              : presentOf(state);
    },
    unmergeable: () => void (forge.mergeable = false),
    unsure: () => void (forge.mergeable = "unknown"),
    lose: (what) => void (forge.lose = what),
    merges: () => forge.merges,
    writer: { write: provider.write, directory },
  };
}

/** assigning answers GitHub's assign calls, which only the claim case makes. */
function assigning() {
  const held: string[] = [];
  return async (_url: string, init: RequestInit): Promise<Response> => {
    if (init.method === "POST") held.push(...(JSON.parse(String(init.body)).assignees as string[]));
    return Response.json({ assignees: held.map((login) => ({ login })) });
  };
}

const run = (status: string, conclusion: string | null) => [{ status, conclusion, name: "ci", app: { id: 15368 } }];

/** onGitHub is the GitHub adapter over fake HTTP answers. */
export function onGitHub(): LoopProvider {
  const gh = fakeGitHub();
  let lost: "answer" | "merge" | undefined;
  let head = HEAD_SHA;
  const at = (sha: string) => ({ head: { sha, ref: "wboard-7", repo: { full_name: "acme/app" } } });
  const fetch: typeof gh.fetcher = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    // What a seal's capture also reads: the repository, and the compare's merge base.
    if (pathname === "/repos/acme/app") return Response.json({ default_branch: "main" });
    if (pathname.includes("/compare/main...") && searchParams.has("page"))
      return Response.json({ merge_base_commit: { sha: "b".repeat(40) }, files: gh.options.files ?? FILES });
    const response = await gh.fetcher(url, init);
    if (init.method !== "PUT" || !lost) return response;
    if (lost === "answer")
      gh.options.pull = { ...at(head), state: "closed", merged: true, merge_commit_sha: MERGE_SHA };
    else gh.options.pull = at(head);
    throw new TypeError("fetch failed");
  };
  const credentials = { mergeToken: "merge-token", mint: async () => ({ token: "fix-token" }) };
  const write = githubWriteSide({ org: "acme", fetch, ...credentials });
  return {
    settings: { fetch, ...credentials },
    link: PR,
    head: () => head,
    pushAnother: () => {
      gh.options.diff = DIFF.replace("x = 1", "x = 2");
      gh.options.pull = at((head = "e".repeat(40)));
    },
    rebase: () => {
      gh.options.pull = at((head = "e".repeat(40)));
      gh.options.branch = { commit: { sha: "f".repeat(40) } };
      gh.options.baseCompare = { status: "ahead", total_commits: 1, files: [{ filename: "docs/other.md" }] };
    },
    checks: (state) => {
      if (state === "failed") gh.options.runs = run("completed", "failure");
      else if (state === "absent") gh.options.runs = [];
      else if (state === "pending") gh.options.runs = run("in_progress", null);
      else gh.options.checksStatus = state === "down" ? 502 : 404;
    },
    unmergeable: () => void (gh.options.pull = { mergeable: false, mergeable_state: "dirty" }),
    unsure: () => void (gh.options.pull = { mergeable: null }),
    lose: (what) => void (lost = what),
    merges: () => gh.calls.filter((call) => call.method === "PUT").map((call) => String(JSON.parse(call.body!).sha)),
    writer: {
      write: githubProvider({ fetch: assigning(), directory: write.directory, assignToken: "t" }).write,
      directory: write.directory,
    },
  };
}
