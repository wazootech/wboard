import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { SourceReader } from "@/core/scm/provider.ts";

/** ReviewSource is what reading a review's material needs from a provider: its readers and its repository directory. */
export interface ReviewSource {
  reader: Pick<SourceReader, "readChange" | "readWorkItemText" | "readPatch">;
  directory: RepoDirectory;
}
