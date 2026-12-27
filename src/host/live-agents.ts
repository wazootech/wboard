import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { resolveProgram } from "@/core/proc/spawn.ts";
import { AGENT_LIVES } from "@/core/scm/host-failures.ts";
import { alive } from "@/host/open-runs.ts";
import { PlanError } from "@/host/plan.ts";
import { type SeenFile, seenFile } from "@/host/seen.ts";

/**
 * The agents this computer's hosts started in a work folder, kept on disk (#542). An agent can outlive a killed host,
 * and a new Start would then put a second agent in the same folder. So a Start asks here first.
 */

/** liveAgentsPath is where a host keeps the agents it started. */
export const liveAgentsPath = (): string => join(homedir(), ".config", "wboard", "live-agents.json");

/** CLOCK_SLACK_MS is how much later than the host noted it a process may say it started, and still be the same one. */
const CLOCK_SLACK_MS = 60_000;

/** Proc is a running process: its ID, its parent's, and when it started, in ms. */
export interface Proc {
  pid: number;
  parent: number;
  started: number;
}

/** FIELDS prints a Windows process as one line. */
const FIELDS = `"$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToUniversalTime().ToString('o'))"`;

/**
 * listCommand prints a line per process: its ID, its parent's, and when it started. On Windows it lists the children
 * too, which still name a parent that is gone; `conhost.exe` is only a console. Elsewhere an orphan names another
 * parent, so only the process itself is listed.
 */
const listCommand = (pid: number): string[] =>
  process.platform === "win32"
    ? [
        "powershell",
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter 'ProcessId=${pid} OR ParentProcessId=${pid}' -ErrorAction Stop | Where-Object Name -ne 'conhost.exe' | ForEach-Object { ${FIELDS} }`,
      ]
    : ["ps", "-o", "pid=,ppid=,lstart=", "-p", String(pid)];

/** family lists the process `pid` and, on Windows, its children, or undefined when the system does not say. */
export function family(pid: number): Proc[] | undefined {
  try {
    const [program = "", ...args] = resolveProgram(listCommand(pid));
    const env = { ...process.env, LC_ALL: "C", TZ: "UTC" };
    const ran = spawnSync(program, args, { encoding: "utf8", windowsHide: true, timeout: 15_000, env });
    const lines = (ran.stdout ?? "").split("\n").filter((line) => line.trim());
    // `ps` fails the same way when there is no such process, so the system is asked again.
    if (lines.length === 0) return (process.platform === "win32" ? ran.status === 0 : !alive(pid)) ? [] : undefined;
    // `ps` does not name the time zone it was given.
    const zone = process.platform === "win32" ? "" : " UTC";
    const found = lines.map((line) => {
      const [id, parent, ...at] = line.trim().split(/\s+/);
      return { pid: Number(id), parent: Number(parent), started: Date.parse(at.join(" ") + zone) };
    });
    return found.some((one) => Number.isNaN(one.started)) ? undefined : found;
  } catch {
    return undefined;
  }
}

/** sameFolder is a folder's spelling to compare by: Windows takes any case and either slash. */
const sameFolder = (folder: string): string => {
  const full = resolve(folder);
  return process.platform === "win32" ? full.toLowerCase() : full;
};

/**
 * leftOf finds what still runs of the agent started as `pid` at `at`: that process, or a child it left behind, as
 * `cmd /c` leaves one when its host is killed. A process that got the same ID later is not it, nor are its children.
 */
function leftOf(found: Proc[], pid: number, at: number): number | undefined {
  const self = found.find((one) => one.pid === pid);
  if (self && self.started <= at + CLOCK_SLACK_MS) return pid;
  const until = self?.started ?? Infinity;
  const child = found.find((one) => one.parent === pid && one.started >= at - CLOCK_SLACK_MS && one.started < until);
  return child?.pid;
}

/** LiveAgents keeps each agent as `<process ID>:<when it was started, in ms>:<run ID>:<folder>`. */
export class LiveAgents {
  constructor(
    private readonly file: SeenFile = seenFile(liveAgentsPath()),
    /** probe lists a process and its children, replaceable in tests. */
    private readonly probe: (pid: number) => Proc[] | undefined = family,
  ) {}

  /** add records the agent of a run in a folder. An agent that never got a process ID never ran. */
  add(folder: string, run: string, pid: number | undefined, now = Date.now()): void {
    if (pid !== undefined) this.save([...this.file.load(), `${pid}:${now}:${run}:${folder}`]);
  }

  /** drop forgets the agent of a run that ended. */
  drop(run: string): void {
    this.save(this.file.load().filter((entry) => entry.split(":")[2] !== run));
  }

  /** refuse throws when an agent a host started in `folder` still runs, and forgets the ones that ended. */
  refuse(folder: string): void {
    const at = (entry: string) => sameFolder(entry.split(":").slice(3).join(":"));
    const mine = this.file.load().filter((entry) => at(entry) === sameFolder(folder));
    for (const entry of mine) {
      const [pid = "", began = "", run = ""] = entry.split(":");
      const found = this.probe(Number(pid));
      // Not knowing refuses, and keeps the record: a wrong refusal loses no work.
      if (!found)
        throw new PlanError(
          `could not tell whether process ${pid}, the agent of ${run}, or a program it started still runs in ${folder}; end it if so, then delete ${liveAgentsPath()}`,
          AGENT_LIVES,
        );
      const left = leftOf(found, Number(pid), Number(began));
      if (left !== undefined)
        throw new PlanError(`process ${left}, the agent of ${run}, still runs in ${folder}; end it first`, AGENT_LIVES);
      this.drop(run);
    }
  }

  private save(entries: string[]): void {
    try {
      this.file.save(entries);
    } catch {
      // A host that cannot write its file still runs; it only cannot see an agent it left behind.
    }
  }
}
