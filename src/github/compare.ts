import type { TaskRef } from "@/backend/managed-agents-map.ts";
import { type GitHubRead, GitHubError, githubGet, isTransient } from "@/backend/review-policy/pull.ts";
import { TransientError } from "@/core/scm/transient.ts";
import type { ChangedFile, Comparison, PullEnd, ScopeSource } from "@/core/seal/source.ts";

const JSON_TYPE = "application/vnd.github+json";
const DIFF_TYPE = "application/vnd.github.diff";

/** statusOf is a GitHub answer's HTTP status, or undefined when the failure was not an answer. */
const statusOf = (e: unknown): number | undefined => (e instanceof GitHubError ? e.status : undefined);

/**
 * get makes one GET and reads its body; a failure worth retrying, in the headers or in the body, is thrown as a
 * TransientError, and any other answer as itself.
 */
async function get(
  read: GitHubRead,
  ref: TaskRef,
  path: string,
  accept: string,
  as: "json" | "text",
): Promise<unknown> {
  try {
    const response = await githubGet(read, ref, path, accept);
    return as === "json" ? await response.json() : await response.text();
  } catch (error) {
    if (isTransient(error)) {
      throw new TransientError(error instanceof Error ? error.message : "GitHub failed", { cause: error });
    }
    throw error;
  }
}

interface FileJson {
  filename?: unknown;
  previous_filename?: unknown;
  sha?: unknown;
  status?: unknown;
}

interface CompareJson {
  merge_base_commit?: { sha?: unknown };
  files?: unknown;
}

/** fileOf reads one compare file entry, or throws when it has no name. */
function fileOf(file: FileJson): ChangedFile {
  if (typeof file.filename !== "string") throw new Error("GitHub listed a file without a name");
  return {
    filename: file.filename,
    ...(typeof file.previous_filename === "string" && { previous_filename: file.previous_filename }),
    sha: typeof file.sha === "string" ? file.sha : null,
    status: typeof file.status === "string" ? file.status : "",
  };
}

/** expectedIn counts the files a diff changes, one per `diff --git` header. */
const expectedIn = (diff: string): number => diff.split("\n").filter((l) => l.startsWith("diff --git ")).length;

/**
 * githubSource reads what a run pushed from GitHub, for captureScope. The compare endpoint lists changed files only
 * on the first page of results, and at most 300 of them for the whole comparison (GitHub's REST reference, "Compare
 * two commits"). So `compare` reads that one page and counts the files in the diff itself; a change of more than 300
 * files then has fewer listed files than the diff holds, and captureScope fails closed with `diff_incomplete`.
 */
export function githubSource(read: GitHubRead, ref: TaskRef): ScopeSource {
  return {
    async repo() {
      try {
        const json = (await get(read, ref, "", JSON_TYPE, "json")) as { default_branch?: unknown };
        return typeof json.default_branch === "string" && json.default_branch
          ? { defaultBranch: json.default_branch }
          : null;
      } catch (error) {
        if (error instanceof TransientError) throw error;
        return null;
      }
    },
    async branchHead(branch) {
      try {
        const path = `/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`;
        const json = (await get(read, ref, path, JSON_TYPE, "json")) as { object?: { sha?: unknown } };
        const sha = json.object?.sha;
        if (typeof sha !== "string") throw new Error("GitHub gave a branch without a commit");
        return sha;
      } catch (error) {
        if (statusOf(error) === 404) return null;
        throw error;
      }
    },
    async pullHead(pull): Promise<PullEnd | null> {
      const json = (await get(read, ref, `/pulls/${pull}`, JSON_TYPE, "json")) as {
        head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null };
        base?: { sha?: unknown };
      };
      const { head, base } = json;
      if (typeof head?.ref !== "string" || typeof head.sha !== "string" || typeof base?.sha !== "string") return null;
      // A fork's pull request can use the same branch name; it is not this run's push.
      const own = `${ref.owner}/${ref.repo}`.toLowerCase();
      if (typeof head.repo?.full_name !== "string" || head.repo.full_name.toLowerCase() !== own) {
        throw new Error("the pull request head is not in this repository");
      }
      return { headRef: head.ref, headSha: head.sha, baseSha: base.sha };
    },
    async compare(base, head): Promise<Comparison> {
      const range = `/compare/${encodeURIComponent(base)}...${head}`;
      const meta = (await get(read, ref, `${range}?per_page=1&page=1`, JSON_TYPE, "json")) as CompareJson;
      const mergeBase = meta.merge_base_commit?.sha;
      if (typeof mergeBase !== "string" || !Array.isArray(meta.files)) throw new Error("GitHub gave no comparison");
      const files = (meta.files as FileJson[]).map(fileOf);
      let diff: string | undefined;
      try {
        diff = (await get(read, ref, range, DIFF_TYPE, "text")) as string;
      } catch (error) {
        // GitHub refuses a diff that is too large with 406 or 422.
        if (statusOf(error) !== 406 && statusOf(error) !== 422) throw error;
      }
      return { diff, files, expected: diff === undefined ? 0 : expectedIn(diff), mergeBase };
    },
    async headModes(head, paths) {
      try {
        const json = (await get(read, ref, `/git/trees/${head}?recursive=1`, JSON_TYPE, "json")) as {
          tree?: { path?: unknown; mode?: unknown }[];
          truncated?: unknown;
        };
        if (json.truncated !== false || !Array.isArray(json.tree)) return {};
        const wanted = new Set(paths);
        const modes: Record<string, string> = {};
        for (const e of json.tree)
          if (typeof e.path === "string" && typeof e.mode === "string" && wanted.has(e.path)) modes[e.path] = e.mode;
        return modes;
      } catch {
        return {};
      }
    },
  };
}
