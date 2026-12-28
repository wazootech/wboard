/** Step is what one part of `wboard init` found or did. `fix` is the only mark that needs the person. */
export interface Step<T = undefined> {
  mark: "ok" | "done" | "skip" | "fix";
  text: string;
  /** What later steps need from this one, when it worked. */
  value?: T;
}

/** Ask puts a question to the person and gives their answer, trimmed. There is none without a terminal. */
export type Ask = (question: string) => Promise<string>;

/** reason is an error's message, for a Step's text. */
export const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));
