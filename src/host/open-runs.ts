import { homedir } from "node:os";
import { join } from "node:path";
import { type SeenFile, seenFile } from "@/host/seen.ts";
import { CHECK_AGENT } from "@/presence/run-wire.ts";

/**
 * The runs a host took and has not reported the end of, kept on disk, so a restarted host can say they are lost (#536).
 * Windows only: there an agent the host starts directly was seen to die with it, while one started through `cmd /c`
 * outlived a killed host, so the reason asks a person to look. Elsewhere the host claims nothing, and the server's
 * silence rule ends the run.
 */

/** LOST is why a run ends when the host that ran it is gone. */
export const LOST = `the host restarted during the run, so its result is lost; ${CHECK_AGENT}`;

/** openRunsPath is where a host keeps the runs it has not reported the end of. */
export const openRunsPath = (): string => join(homedir(), ".config", "wboard", "open-runs.json");

/** alive says whether a process with this ID runs. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** OpenRuns keeps each open run as `<host's process ID>:<run ID>`, so one host never speaks for another that runs. */
export class OpenRuns {
  constructor(
    private readonly file: SeenFile,
    private readonly pid: number = process.pid,
    private readonly running: (pid: number) => boolean = alive,
  ) {}

  /** add records a run this host took. */
  add(id: string): void {
    this.save([...this.file.load().filter((entry) => !entry.endsWith(`:${id}`)), `${this.pid}:${id}`]);
  }

  /** drop forgets a run whose end was sent. */
  drop(id: string): void {
    this.save(this.file.load().filter((entry) => !entry.endsWith(`:${id}`)));
  }

  /** lost lists the runs of hosts that are gone, and makes them this host's until their end is sent. */
  lost(): string[] {
    const gone = this.file.load().flatMap((entry) => {
      const [owner, id] = entry.split(":");
      // A host that just started has no runs, so one under its own process ID is an earlier process's.
      return id && (Number(owner) === this.pid || !this.running(Number(owner))) ? [id] : [];
    });
    for (const id of gone) this.add(id);
    return gone;
  }

  private save(entries: string[]): void {
    try {
      this.file.save(entries);
    } catch {
      // A host that cannot write its file still runs; the server's silence rule covers a restart.
    }
  }
}

/** openRuns is this host's OpenRuns, or undefined where the host cannot claim that a run's agent died with it. */
export function openRuns(platform: NodeJS.Platform = process.platform, path = openRunsPath()): OpenRuns | undefined {
  return platform === "win32" ? new OpenRuns(seenFile(path)) : undefined;
}
