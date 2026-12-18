import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** SEEN_MAX bounds how many run IDs a host remembers, so a run sent again is never run twice (#259). */
export const SEEN_MAX = 500;

/** SeenFile keeps the run IDs a host took across restarts. */
export interface SeenFile {
  load(): string[];
  save(ids: string[]): void;
}

/** seenRunsPath is where a host keeps the IDs of the runs it took. */
export const seenRunsPath = (): string => join(homedir(), ".config", "wboard", "seen-runs.json");

/** seenFile keeps run IDs as a JSON list at `path`; a missing or unreadable file reads as none. */
export function seenFile(path = seenRunsPath()): SeenFile {
  return {
    load() {
      try {
        const value: unknown = JSON.parse(readFileSync(path, "utf8"));
        return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
      } catch {
        return [];
      }
    },
    save(ids) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(ids));
    },
  };
}

/**
 * SeenRuns remembers the last SEEN_MAX runs a host took, and each one's latest status text while this process has it.
 * The IDs outlive the process through `file`, so a restarted host does not run a run it already took.
 */
export class SeenRuns {
  private readonly latest = new Map<string, string | undefined>();

  constructor(private readonly file?: SeenFile) {
    for (const id of file?.load().slice(-SEEN_MAX) ?? []) this.latest.set(id, undefined);
  }

  /** take says whether `id` is new, and remembers it. */
  take(id: string): boolean {
    if (this.latest.has(id)) return false;
    this.latest.set(id, undefined);
    for (const old of this.latest.keys()) if (this.latest.size > SEEN_MAX) this.latest.delete(old);
    try {
      this.file?.save([...this.latest.keys()]);
    } catch {
      // A host that cannot write its file still runs; it only forgets across a restart.
    }
    return true;
  }

  /** note keeps the latest status text of a run this host took. */
  note(id: string, text: string): void {
    if (this.latest.has(id)) this.latest.set(id, text);
  }

  /** last is the latest status text of a run, if this process reported one. */
  last(id: string): string | undefined {
    return this.latest.get(id);
  }
}
