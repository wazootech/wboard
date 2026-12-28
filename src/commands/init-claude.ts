import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { runSync } from "@/core/proc/spawn.ts";
import type { Ask, Step } from "@/commands/init-step.ts";

/** mcpStep registers the MCP server with Claude Code for this person, unless it already has one called wboard. */
export function mcpStep(command: string[]): Step {
  if (runSync(["claude", "mcp", "get", "wboard"]).code === 0) {
    return { mark: "ok", text: "Claude Code already has an MCP server called wboard, which was not changed" };
  }
  const added = runSync(["claude", "mcp", "add", "--scope", "user", "wboard", "--", ...command, "mcp"]);
  if (added.code === 0) return { mark: "done", text: "added the MCP server wboard to Claude Code" };
  return { mark: "fix", text: `Claude Code did not add the MCP server: ${added.stderr || `exit ${added.code}`}` };
}

const EVENTS = ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop", "SessionEnd"];
const OURS = /\bwb(oard)?(\.\w+)?(\\?["'])? hook\b/;

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** withHooks adds `command` to each event that has no wboard hook yet, and says which. It throws on another shape. */
export function withHooks(settings: unknown, command: string): { settings: object; added: string[] } {
  const hooks = isMap(settings) ? (settings.hooks ?? {}) : undefined;
  if (!isMap(settings) || !isMap(hooks)) throw new Error("not the shape of a Claude Code settings file");
  const added = EVENTS.filter((event) => !OURS.test(JSON.stringify(hooks[event] ?? [])));
  const more = added.map((event) => {
    const old = hooks[event] ?? [];
    if (!Array.isArray(old)) throw new Error(`hooks.${event} is not a list`);
    const ours = { ...(event === "PostToolUse" && { matcher: "*" }), hooks: [{ type: "command", command }] };
    return [event, [...old, ours]] as const;
  });
  return { settings: { ...settings, hooks: { ...hooks, ...Object.fromEntries(more) } }, added };
}

function read(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "{}";
    throw error;
  }
}

/** hooksStep offers the heartbeat hooks, and adds them to the person's Claude Code settings only on a yes. */
export async function hooksStep(command: string[], wanted: boolean, ask?: Ask): Promise<Step> {
  const path = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json");
  // Claude Code runs a hook's command through a shell, so a path is quoted.
  const line = [...command.map((part) => (/[^\w.-]/.test(part) ? `"${part}"` : part)), "hook"].join(" ");
  let result: ReturnType<typeof withHooks>;
  try {
    result = withHooks(JSON.parse(read(path)), line);
  } catch (error) {
    // A parse error can quote the file, which may hold secrets.
    const why = error instanceof SyntaxError ? "it is not valid JSON" : (error as Error).message;
    return { mark: "fix", text: `could not read the hooks in ${path}: ${why}` };
  }
  if (result.added.length === 0) return { mark: "ok", text: `${path} already has the hooks` };
  const question = `Add wboard's hooks to ${path}, so Claude Code sends heartbeats by itself? [y/N] `;
  if (!wanted && !/^y(es)?$/i.test((await ask?.(question)) ?? "")) {
    return { mark: "skip", text: "no hooks added; `wboard init --hooks` adds them" };
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(result.settings, null, 2)}\n`);
  return { mark: "done", text: `added the hooks to ${path}` };
}
