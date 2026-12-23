import type { AgentRun } from "@/agent/contract.ts";
import { setNames, startsProgram } from "@/agent/run-env.ts";
import type { Billing } from "@/core/spend.ts";

/**
 * Who pays for a Claude Code run, by its documented order of precedence:
 * https://code.claude.com/docs/en/authentication#authentication-precedence. An unset key proves no subscription, so
 * that takes `claude auth status` saying so (https://code.claude.com/docs/en/cli-reference#cli-commands).
 */

// Each one outranks the subscription, and none says who is billed: a cloud provider, a bearer token, a gateway or
// proxy, or a profile.
const ELSEWHERE =
  /^(CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY|ANTHROPIC_AWS|MANTLE)|ANTHROPIC_(AUTH_TOKEN|BASE_URL|PROFILE|FEDERATION_RULE_ID))$/;

// Flags that change which settings a run reads, so what `claude auth status` said may not hold for it.
const SETTINGS = /^--(settings|setting-sources|managed-settings)(=|$)/;

const METHODS = ["none", "claude.ai", "oauth_token", "api_key", "api_key_helper", "third_party"];
const PROGRAM = "claude";

/** askClaudeSignIn is the read-only command that says how Claude Code is signed in, only for `claude` itself. */
export const askClaudeSignIn = (command: string[]): string[] | undefined =>
  startsProgram(command, PROGRAM) ? [command[0]!, "auth", "status"] : undefined;

/** readClaudeSignIn keeps the method from `claude auth status` and nothing else: the rest names the account. */
export function readClaudeSignIn(stdout: string): string | undefined {
  try {
    const { authMethod } = JSON.parse(stdout) as { authMethod?: unknown };
    return METHODS.find((method) => method === authMethod);
  } catch {
    return undefined;
  }
}

/** claudeBilling says who pays for a run. Whatever it cannot tell apart is unknown. */
export function claudeBilling({ command, env, signIn }: AgentRun): Billing {
  const set = setNames(env);
  if (!startsProgram(command, PROGRAM) || signIn === "third_party") return "unknown";
  if (command.some((part) => SETTINGS.test(part)) || set.some((name) => ELSEWHERE.test(name))) return "unknown";
  // With `-p`, a key in the environment is always used.
  if (set.includes("ANTHROPIC_API_KEY")) return "api_key";
  // `--bare` reads no sign-in.
  if (command.includes("--bare")) return "unknown";
  if (signIn === "api_key" || signIn === "api_key_helper") return "api_key";
  // The docs tie `oauth_token` to a subscription only through this variable, which `claude setup-token` fills.
  const token = signIn === "oauth_token" && set.includes("CLAUDE_CODE_OAUTH_TOKEN");
  return signIn === "claude.ai" || token ? "subscription" : "unknown";
}
