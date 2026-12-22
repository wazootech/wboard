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

/** Checks is how a case leaves the head's checks: a result, a list the provider will not show, or an outage. */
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
  /** checks sets the current head's checks, and no other commit's. */
  checks(state: Checks): void;
  unmergeable(): void;
  /** unsure leaves the provider not yet saying whether it can merge, and sure lets it say yes. */
  unsure(): void;
  sure(): void;
  /** refuse adds a branch rule that refuses the merge. */
  refuse(): void;
  /** required sets how many checks the target requires. */
  required(count: 0 | "unknown"): void;
  /** pushDuringRead lands another patch while the changed files are next read. */
  pushDuringRead(): void;
  /** shortList has the provider list fewer changed files than it counts. */
  shortList(): void;
  /** touch adds a file to the change, before its review. */
  touch(path: string): void;
  /** moveBase changes a covered file on the base branch. */
  moveBase(): void;
  fork(): void;
  otherBranch(): void;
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
  const pushAnother = () => void push(forge, "wboard-7", { "src/x.ts": "export const x = 2;" });
  return {
    forge,
    settings: { provider, directory, reader: async () => forgeRepoReader(forge, directory) },
    link: forge.link,
    head: () => tipOf(forge, "wboard-7"),
    pushAnother,
    rebase: () => {
      const patch = forge.commits[tipOf(forge, "wboard-7")]!.files["src/x.ts"]!;
      forge.branches["wboard-7"] = push(forge, "main", { "docs/other.md": "other" });
      push(forge, "wboard-7", { "src/x.ts": patch });
    },
    checks: (state) => {
      if (state === "down") forge.down = true;
      else {
        const fixed = { absent: absentOf<never>("no checks ran"), unreadable: unknownOf<never>("not shown") };
        forge.checks[tipOf(forge, "wboard-7")] =
          state === "absent" || state === "unreadable" ? fixed[state] : presentOf(state);
      }
    },
    unmergeable: () => void (forge.mergeable = false),
    unsure: () => void (forge.mergeable = "unknown"),
    sure: () => void (forge.mergeable = true),
    refuse: () => void (forge.refuses = true),
    required: (count) => void (forge.required = count),
    pushDuringRead: () => {
      forge.during = () => {
        delete forge.during;
        pushAnother();
      };
    },
    shortList: () => void (forge.short = true),
    touch: (path) => void push(forge, "wboard-7", { [path]: "touched" }),
    moveBase: () => void push(forge, "main", { "src/x.ts": "theirs" }),
    fork: () => void (forge.change.fromFork = true),
    otherBranch: () => {
      forge.branches.other = tipOf(forge, "wboard-7");
      forge.change.source = "other";
    },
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
  /** Once set, the branch rules are readable one more time, for the checks, and then not for the count of them. */
  let rulesReads: number | undefined;
  const at = (sha: string, ref = "wboard-7", full_name = "acme/app") => ({
    head: { sha, ref, repo: { full_name } },
  });
  /** answer changes what GitHub says of the pull request, keeping earlier changes. */
  const answer = (over: Record<string, unknown>) => void (gh.options.pull = { ...gh.options.pull, ...over });
  const pushAnother = () => {
    gh.options.diff = DIFF.replace("x = 1", "x = 2");
    answer(at((head = "e".repeat(40))));
  };
  const baseMoved = (filename: string) => {
    gh.options.branch = { commit: { sha: "f".repeat(40) } };
    gh.options.baseCompare = { status: "ahead", total_commits: 1, files: [{ filename }] };
  };
  const fetch: typeof gh.fetcher = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    // What a seal's capture also reads: the repository, and the compare's merge base.
    if (pathname === "/repos/acme/app") return Response.json({ default_branch: "main" });
    if (pathname.includes("/compare/main...") && searchParams.has("page"))
      return Response.json({ merge_base_commit: { sha: "b".repeat(40) }, files: gh.options.files ?? FILES });
    if (pathname.includes("/rules/") && rulesReads !== undefined && rulesReads++ > 0) return Response.json(null);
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
    pushAnother,
    rebase: () => {
      answer(at((head = "e".repeat(40))));
      baseMoved("docs/other.md");
    },
    checks: (state) => {
      const answers = {
        absent: [],
        failed: run("completed", "failure"),
        pending: run("in_progress", null),
        unreadable: 404,
        down: 502,
      };
      gh.options.commitRuns = { ...gh.options.commitRuns, [head]: answers[state] };
    },
    unmergeable: () => answer({ mergeable: false, mergeable_state: "dirty" }),
    unsure: () => answer({ mergeable: null }),
    sure: () => answer({ mergeable: true }),
    refuse: () => void (gh.options.mergeStatus = 405),
    required: (count) => void (count === 0 ? (gh.options.rules = []) : (rulesReads = 0)),
    pushDuringRead: () => {
      gh.options.during = {
        files: () => {
          delete gh.options.during;
          pushAnother();
        },
      };
    },
    shortList: () => answer({ changed_files: 2 }),
    touch: (path) => {
      gh.options.files = [...FILES, { filename: path, status: "added", sha: "9".repeat(40) }];
      const added = `new file mode 100644\nindex 0000000..3333333\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`;
      gh.options.diff = `${DIFF}diff --git a/${path} b/${path}\n${added}`;
    },
    moveBase: () => baseMoved("src/x.ts"),
    fork: () => answer(at(head, "wboard-7", "bob/app")),
    otherBranch: () => answer(at(head, "other")),
    lose: (what) => void (lost = what),
    merges: () => gh.calls.filter((call) => call.method === "PUT").map((call) => String(JSON.parse(call.body!).sha)),
    writer: {
      write: githubProvider({ fetch: assigning(), directory: write.directory, assignToken: "t" }).write,
      directory: write.directory,
    },
  };
}
