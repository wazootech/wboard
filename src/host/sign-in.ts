import { agentFor } from "@/agent/registry.ts";

/** Output runs a program and returns what it printed, or undefined when it could not be run or took too long. */
export type Output = (argv: string[]) => string | undefined;

/**
 * signIns asks each headless harness how it is signed in, once when the host starts (#397). wboard signs in for nobody
 * and reads no credential file. Only the sign-in method is kept.
 */
export function signIns(runs: Record<string, string[]>, output: Output): Record<string, string> {
  const answers = Object.entries(runs).flatMap(([harness, command]) => {
    const { askSignIn, readSignIn } = agentFor(harness);
    const argv = askSignIn?.(command);
    const printed = argv && output(argv);
    const method = printed ? readSignIn?.(printed) : undefined;
    return method ? [[harness, method] as const] : [];
  });
  return Object.fromEntries(answers);
}
