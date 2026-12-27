import type { Config } from "@/config/types.ts";
import { which } from "@/core/proc/which.ts";
import { createGitHub, githubToken } from "@/github/client.ts";
import { collectTasks } from "@/github/sources.ts";
import { reason, type Step } from "@/commands/init-step.ts";
import { createPresenceClient } from "@/presence/client.ts";
import { withSources } from "@/presence/sources.ts";

/** gitHubStep finds a GitHub token, from the environment or from `gh`. */
export function gitHubStep(): Step<string> {
  if (process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN) {
    return { mark: "ok", text: "found a GitHub token in the environment", value: githubToken() };
  }
  if (!which("gh")) {
    return { mark: "fix", text: "gh is not installed; get it from https://cli.github.com, then run `gh auth login`" };
  }
  try {
    return { mark: "ok", text: "gh is signed in", value: githubToken() };
  } catch {
    return { mark: "fix", text: "gh is not signed in; run `gh auth login`" };
  }
}

/** boardStep asks the server who this is, then reads one work item from each source, as `ls` and `next` will. */
export async function boardStep(config: Config, token: string): Promise<Step> {
  const server = config.server ?? "";
  try {
    const { login } = await createPresenceClient(server, token).whoami();
    const board = await withSources(config, token);
    const sources = board.sources.map((source) => ({ ...source, limit: 1 }));
    await collectTasks(createGitHub(token), { ...board, sources });
    return { mark: "ok", text: `${server} knows you as ${login}, and its work items can be read` };
  } catch (error) {
    const why = reason(error);
    const hint = why.includes("read:project") ? "; run `gh auth refresh -s read:project`" : "";
    return { mark: "fix", text: `could not read the board at ${server}: ${why}${hint}` };
  }
}
