import type { RepoDirectory } from "@/core/scm/directory.ts";
import { presentOf, unknownOf } from "@/core/scm/fact.ts";
import type { SourceReader } from "@/core/scm/provider.ts";
import { readBaseChanges } from "@/github/base-changes.ts";
import { JSON_TYPE, readFiles, treeModes, UnlistedFiles } from "@/github/files.ts";
import { type GitHubRead, githubGet, refIn } from "@/github/rest.ts";

/** GateReader is the part of a provider's read side the merge gate reads beyond the change, its patch and its checks. */
export type GateReader = Pick<
  SourceReader,
  "readDiff" | "readChangedFiles" | "readHeadModes" | "readBranchTip" | "readBaseChanges"
>;

/** GateReadDeps are what the gate's reads need: a read-only token or none, a transport, a directory. */
export interface GateReadDeps extends GitHubRead {
  directory: RepoDirectory;
}

/** githubGateReader reads a diff, changed files, tree modes, a branch's tip and its changes with GET requests only. */
export function githubGateReader(deps: GateReadDeps): GateReader {
  return {
    readDiff: async (pin) => {
      const range = `/compare/${pin.base.id}...${pin.head.id}`;
      const ref = refIn(deps.directory, pin.change.repo);
      return (await githubGet(deps, ref, range, "application/vnd.github.diff")).text();
    },
    readChangedFiles: async (pin, count) => {
      const ref = refIn(deps.directory, pin.change.repo);
      try {
        return presentOf(await readFiles(deps, ref, pin.base.id, pin.head.id, count));
      } catch (error) {
        if (error instanceof UnlistedFiles) return unknownOf(error.message);
        throw error;
      }
    },
    readHeadModes: async (head, paths) => {
      const modes = await treeModes(deps, refIn(deps.directory, head.repo), head.id, paths);
      return modes ? presentOf(modes) : unknownOf("the head tree was not read in full");
    },
    readBranchTip: async (repo, branch) => {
      const path = `/branches/${encodeURIComponent(branch)}`;
      const response = await githubGet(deps, refIn(deps.directory, repo), path, JSON_TYPE);
      const tip = ((await response.json()) as { commit?: { sha?: unknown } | null } | null)?.commit?.sha;
      return typeof tip === "string" && tip !== ""
        ? presentOf({ repo, id: tip })
        : unknownOf("GitHub gave no tip for the base branch");
    },
    readBaseChanges: (since, tip) => readBaseChanges(deps, refIn(deps.directory, since.repo), since.id, tip.id),
  };
}
