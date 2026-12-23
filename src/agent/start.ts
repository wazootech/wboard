import type { AgentCommand, AgentStart } from "@/agent/contract.ts";

/** fillCommand replaces `{prompt}`, `{cwd}`, `{task}`, and `{model}` in each argument of a configured command. */
export function fillCommand(command: string[], values: { prompt: string; cwd: string; task: string; model?: string }) {
  const fill = (part: string) =>
    part
      .replaceAll("{prompt}", values.prompt)
      .replaceAll("{cwd}", values.cwd)
      .replaceAll("{task}", values.task)
      .replaceAll("{model}", values.model ?? "");
  return command.map(fill);
}

/**
 * templateStart runs the person's command as written. A command without `{prompt}` gets the prompt on stdin, as
 * `claude -p` reads it: a reviewer's diff is too long for a Windows command line.
 */
export function templateStart({ command, prompt, cwd, task, model }: AgentStart): AgentCommand {
  const argv = fillCommand(command, { prompt, cwd, task, model });
  return command.some((part) => part.includes("{prompt}")) ? { argv } : { argv, input: prompt };
}
