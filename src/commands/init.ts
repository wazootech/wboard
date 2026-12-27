import { createInterface } from "node:readline/promises";
import { UsageError } from "@/cli/options.ts";
import { which } from "@/core/proc/which.ts";
import { boardStep, gitHubStep } from "@/commands/init-check.ts";
import { hooksStep, mcpStep } from "@/commands/init-claude.ts";
import { type BoardFlags, configStep } from "@/commands/init-config.ts";
import { installStep } from "@/commands/init-install.ts";
import { type Ask, reason, type Step } from "@/commands/init-step.ts";

/** InitOptions are the flags `wboard init` takes. */
export interface InitOptions extends BoardFlags {
  /** Add the hooks without asking. */
  hooks: boolean;
}

/** terminalAsk asks on the terminal. Ending the input (Ctrl+D) is an empty answer. */
const terminalAsk: Ask = async (question) => {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const ended = new Promise<string>((resolve) => terminal.once("close", () => resolve("")));
  const answer = await Promise.race([terminal.question(question), ended]);
  terminal.close();
  return answer.trim();
};

/**
 * init joins this computer to a board, and prints a line for each step. It changes nothing that is already set up, so
 * it can run again. It returns 1 when a step needs the person.
 */
export async function init(options: InitOptions, tty = process.stdin.isTTY && process.stdout.isTTY): Promise<number> {
  const ask = tty ? terminalAsk : undefined;
  let broken = false;
  const step = async <T>(work: () => Step<T> | Promise<Step<T>>): Promise<T | undefined> => {
    const { mark, text, value } = await Promise.resolve()
      .then(work)
      .catch((error: unknown): Step<T> => {
        if (error instanceof UsageError) throw error;
        return { mark: "fix", text: reason(error) };
      });
    broken ||= mark === "fix";
    process.stdout.write(`${mark.padEnd(5)} ${text}\n`);
    return value;
  };
  const config = await step(() => configStep(options, ask));
  const token = await step(gitHubStep);
  if (config && token) await step(() => boardStep(config, token));
  const command = await step(installStep);
  if (!which("claude")) {
    await step(() => ({ mark: "skip", text: "Claude Code is not installed; once it is, run `wboard init` again" }));
  } else if (command) {
    await step(() => mcpStep(command));
    await step(() => hooksStep(command, options.hooks, ask));
  }
  process.stdout.write(broken ? "\nFix each line marked fix, then run init again.\n" : "\nReady. Try: wboard next\n");
  return broken ? 1 : 0;
}
