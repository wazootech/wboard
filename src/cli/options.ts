import { parseArgs } from "node:util";

/** OPTIONS lists every option wboard knows, for `parseArgs`. */
export const OPTIONS = {
  config: { type: "string" },
  json: { type: "boolean", default: false },
  done: { type: "boolean", default: false },
  port: { type: "string" },
  host: { type: "string", default: "127.0.0.1" },
  org: { type: "string" },
  note: { type: "string" },
  activity: { type: "string" },
  phase: { type: "string" },
  harness: { type: "string" },
  agent: { type: "string" },
  session: { type: "string" },
  url: { type: "string" },
  "no-assign": { type: "boolean", default: false },
  clear: { type: "boolean", default: false },
  limit: { type: "string", default: "5" },
  after: { type: "string" },
  count: { type: "string" },
  out: { type: "string" },
  watch: { type: "boolean", default: false },
  interval: { type: "string", default: "60" },
  help: { type: "boolean", short: "h", default: false },
} as const;

/** OptionName is the long name of one option in OPTIONS. */
export type OptionName = keyof typeof OPTIONS;

/** Values is what `parseArgs` returns for OPTIONS. */
export type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

const HOLD: OptionName[] = ["note", "activity", "phase", "harness", "agent", "session", "url"];

/** COMMANDS maps each command to the options it takes, besides --config and --help. */
export const COMMANDS: Record<string, readonly OptionName[]> = {
  ls: ["json", "done", "watch", "interval"],
  watch: ["json"],
  web: ["port"],
  serve: ["port", "host", "org"],
  claim: [...HOLD, "no-assign"],
  attach: [...HOLD, "no-assign", "clear"],
  update: HOLD,
  run: [...HOLD, "no-assign"],
  release: [],
  next: ["limit", "json"],
  log: ["after", "count", "out"],
  host: [],
  runner: [],
  mcp: [],
  hook: [],
};

/** UsageError is a mistake in how wboard was called. It exits 2. */
export class UsageError extends Error {}

/** Parsed is the command line split into its parts. */
export interface Parsed {
  values: Values;
  positionals: string[];
  /** The long names of the options actually given, without defaults. */
  given: string[];
  /** rest is everything after `--`, untouched, or undefined when there is no `--`. */
  rest?: string[];
}

/** parseCommandLine parses argv, turning parseArgs errors into UsageError. */
export function parseCommandLine(args: string[]): Parsed {
  try {
    const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, options: OPTIONS, tokens: true });
    const given = tokens.flatMap((token) => (token.kind === "option" ? [token.name] : []));
    const end = tokens.find((token) => token.kind === "option-terminator");
    if (!end) return { values, positionals, given };
    const rest = args.slice(end.index + 1);
    return { values, positionals: positionals.slice(0, positionals.length - rest.length), given, rest };
  } catch (error) {
    if (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS")) {
      throw new UsageError(error.message);
    }
    throw error;
  }
}

/** checkOptions throws UsageError for an option the command does not take. */
export function checkOptions(command: string, given: string[]): void {
  const allowed = COMMANDS[command];
  if (!allowed) return;
  for (const name of given) {
    if (name === "config" || name === "help" || allowed.includes(name as OptionName)) continue;
    throw new UsageError(`wboard ${command}: --${name} is not an option of ${command}`);
  }
}
