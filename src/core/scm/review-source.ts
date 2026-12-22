import type { RepoReader, RepoReads } from "@/core/scm/repo-reader.ts";

/** ReviewSource is what reading a review's material needs from a provider: its readers and its repository directory. */
export interface ReviewSource extends Pick<RepoReader, "directory"> {
  reader: Pick<RepoReads, "readChange" | "readWorkItemText" | "readPatch">;
}
