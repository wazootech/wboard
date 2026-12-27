import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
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
    const env = { ...process.env, LC_ALL: "C" };
    const ran = spawnSync(program, args, { encoding: "utf8", windowsHide: true, timeout: 15_000, env });
    const lines = (ran.stdout ?? "").split("\n").filter((line) => line.trim());
    // `ps` exits 1 with no output when there is no such process.
    if (lines.length === 0) return ran.status === 0 || process.platform !== "win32" ? [] : undefined;
    const found = lines.map((line) => {
      const [id, parent, ...at] = line.trim().split(/\s+/);
      return { pid: Number(id), parent: Number(parent), started: Date.parse(at.join(" ")) };
    });
    return found.some((one) => Number.isNaN(one.started)) ? undefined : found;
  } catch {
    return undefined;
  }
}

/** Probe is how LiveAgents looks at processes, replaceable in tests. */
export interface Probe {
  alive: (pid: number) => boolean;
  family: (pid: number) => Proc[] | undefined;
}

/** LiveAgents keeps each agent as `<process ID>:<when it was started, in ms>:<run ID>:<folder>`. */
export class LiveAgents {
  constructor(
    private readonly file: SeenFile = seenFile(liveAgentsPath()),
    private readonly probe: Probe = { alive, family },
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
    const mine = this.file.load().filter((entry) => entry.split(":").slice(3).join(":") === folder);
    for (const entry of mine) {
      const [pid = "", at = "", run = ""] = entry.split(":");
      const left = this.left(Number(pid), Number(at));
      if (left !== undefined)
        throw new PlanError(`process ${left}, the agent of ${run}, still runs in ${folder}; end it first`, AGENT_LIVES);
      this.drop(run);
    }
  }

  /**
   * left finds what still runs of the agent started as `pid` at `at`: that process, or a child it left behind, as
   * `cmd /c` leaves one when its host is killed. A process that got the same ID later is neither, nor are its children.
   */
  private left(pid: number, at: number): number | undefined {
    const found = this.probe.family(pid);
    // With nothing to compare, a person looks: a wrong refusal loses no work.
    if (!found) return this.probe.alive(pid) ? pid : undefined;
    const self = found.find((one) => one.pid === pid);
    if (self && self.started <= at + CLOCK_SLACK_MS) return pid;
    const until = self?.started ?? Infinity;
    const child = found.find((one) => one.parent === pid && one.started >= at - CLOCK_SLACK_MS && one.started < until);
    return child?.pid;
  }

  private save(entries: string[]): void {
    try {
      this.file.save(entries);
    } catch {
      // A host that cannot write its file still runs; it only cannot see an agent it left behind.
    }
  }
}
