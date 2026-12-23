import type { AgentStart } from "@/agent/contract.ts";
import { fillCommand } from "@/agent/start.ts";
import { Said } from "@/core/scm/transient.ts";

/**
 * The person's `host.runs` entry for Codex (#399), read as a list of what is allowed: a flag wboard does not know may
 * loosen the sandbox or read another config, so it is refused rather than passed on or dropped.
 */

/** CodexCommand is a person's entry once it is allowed: their arguments, and where the prompt stood among them. */
export interface CodexCommand {
  args: string[];
  /** given holds the flags the arguments already have, so wboard adds none twice. */
  given: Set<string>;
  input: string;
}

const PLAIN = ["--json", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--skip-git-repo-check"];
// Short spellings, by the long name each flag is checked under.
const SHORT: Record<string, string> = { "-m": "--model", "-s": "--sandbox", "-C": "--cd", "-c": "--config" };
const CONFIG = ["model_reasoning_effort", "model_reasoning_summary", "model_verbosity"];

/** refused says no in wboard's words. It names only the flag or key, never a value, which may be a secret. */
const refused = (what: string) =>
  new Said(`wboard refuses ${what.slice(0, 60)} in host.runs.codex, which could loosen Codex's sandbox; remove it`);

/** valueFor checks one flag's value and returns what to pass, filled in. */
function valueFor(flag: string, value: string, start: AgentStart): string {
  const [filled] = fillCommand([value], start) as [string];
  // Another flag in a value's place would be swallowed, or read by Codex as that flag.
  if (value.startsWith("-")) throw refused(value.split("=")[0]!);
  if (value.includes("{prompt}")) throw refused(`{prompt} after ${flag}`);
  switch (flag) {
    case "--model":
      return start.model;
    case "--sandbox":
      if (value !== "read-only" && value !== "workspace-write") throw refused("that --sandbox mode");
      return start.role === "reviewer" ? "read-only" : "workspace-write";
    case "--cd":
      if (value !== "{cwd}") throw refused("--cd other than {cwd}");
      return filled;
    case "--config": {
      const key = filled.split("=")[0]!.trim();
      if (!CONFIG.includes(key)) throw refused(`-c ${key}`);
      return filled;
    }
    case "--disable":
      if (value !== "hooks") throw refused("--disable other than hooks");
      return filled;
    case "--color":
    case "--thread-source":
      return filled;
    default:
      throw refused(flag);
  }
}

/** codexCommand reads a person's entry, `codex exec` and its flags, or refuses it. */
export function codexCommand(start: AgentStart): CodexCommand {
  const [, subcommand, ...rest] = start.command;
  if (subcommand !== "exec") throw new Said("host.runs.codex must run `codex exec`, with exec right after the program");
  const args = fillCommand([start.command[0]!, "exec"], start);
  const given = new Set<string>();
  let prompt: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const part = rest[i]!;
    if (part.startsWith("-") && part !== "-") {
      const equals = part.startsWith("--") ? part.indexOf("=") : -1;
      const name = equals < 0 ? part : part.slice(0, equals);
      const flag = SHORT[name] ?? name;
      given.add(flag);
      if (PLAIN.includes(flag) && equals < 0) {
        args.push(part);
      } else if (equals >= 0) {
        args.push(`${name}=${valueFor(flag, part.slice(equals + 1), start)}`);
      } else {
        const value = rest[(i += 1)];
        const passed = valueFor(flag, value ?? "", start);
        args.push(part, passed);
      }
    } else if (part.includes("{prompt}") && prompt === undefined) {
      prompt = part;
    } else if (part !== "-") {
      throw refused("an argument that is not a flag or {prompt}");
    }
  }
  const [input] = fillCommand([prompt ?? "{prompt}"], start) as [string];
  return { args, given, input };
}
