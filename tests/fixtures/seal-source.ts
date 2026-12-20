import type { ChangedFile, Comparison, ScopeSource } from "@/core/seal/source.ts";

/** FakeSource is a ScopeSource over plain fields, with the calls it saw. */
export interface FakeSource extends ScopeSource {
  calls: string[];
}

/** Parts overrides what a fake source answers; a function can throw. */
export interface Parts {
  repo?: ScopeSource["repo"];
  branchHead?: ScopeSource["branchHead"];
  pullHead?: ScopeSource["pullHead"];
  compare?: () => Promise<Comparison>;
  headModes?: ScopeSource["headModes"];
  /** cmp is the comparison `compare` answers. */
  cmp?: Comparison;
}

/** file is a changed text file. */
export const file = (filename: string, extra: Partial<ChangedFile> = {}): ChangedFile => ({
  filename,
  sha: "b".repeat(40),
  status: "modified",
  ...extra,
});

/** comparison is a complete compare of `diff` over `files`. */
export function comparison(diff: string, files: ChangedFile[], mergeBase = "m".repeat(40)): Comparison {
  return { diff, files, expected: diff.split("\n").filter((l) => l.startsWith("diff --git ")).length, mergeBase };
}

/** fakeSource answers a pushed branch at `h`x40 unless `parts` says otherwise. */
export function fakeSource(parts: Parts): FakeSource {
  const calls: string[] = [];
  return {
    calls,
    repo: parts.repo ?? (async () => ({ defaultBranch: "main" })),
    branchHead: parts.branchHead ?? (async () => "h".repeat(40)),
    pullHead: parts.pullHead ?? (async () => null),
    compare: async (base, to) => {
      calls.push(`compare ${base}...${to}`);
      if (parts.compare) return parts.compare();
      if (!parts.cmp) throw new Error("no comparison");
      return parts.cmp;
    },
    headModes: parts.headModes ?? (async () => ({})),
  };
}
