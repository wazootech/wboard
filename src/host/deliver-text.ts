/**
 * The words a delivery takes from a model (#399): a title and a description, used only as data. On GitHub an @mention
 * notifies people and "Closes #n" closes an issue, so neither is left able to, in a pull request or a commit.
 */

/** TITLE_MAX caps the title of a commit and a pull request, in characters. */
export const TITLE_MAX = 120;

/** BODY_MAX caps the description of a pull request, in characters. */
export const BODY_MAX = 8000;

const MARKER = /^WBOARD:\s*(DELIVER|BLOCKED)\b.*$/gm;

/** Delivery is what a run asked to have delivered. */
export interface Asked {
  title: string;
  description: string;
}

/** readDelivery finds the delivery a run ends with; a later BLOCKED line takes it back. */
export function readDelivery(text: string): Asked | undefined {
  const last = [...text.matchAll(MARKER)].at(-1);
  if (last?.[1] !== "DELIVER") return undefined;
  const rest = text.slice(last.index + last[0].length).trim();
  const [first = "", ...lines] = rest.split(/\r?\n/);
  return { title: first.replace(/^TITLE:/i, "").trim(), description: lines.join("\n").trim() };
}

/**
 * inert breaks, with a zero-width space, what GitHub reads as a mention, an issue number or a link to one, or as a
 * request to skip the checks.
 */
export const inert = (text: string): string =>
  text
    // Control and direction characters hide text from a reader.
    .replace(/(?![\n\t])[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\[(?=(skip ci|ci skip|no ci|skip actions|actions skip)\])/gi, "[\u200b")
    .replace(/\b(skip)(?=-checks\s*:)/gi, "$1\u200b")
    .replace(/@(?=[\w-])/g, "@\u200b")
    .replace(/#(?=\d)/g, "#\u200b")
    .replace(/\b(GH-)(?=\d)/gi, "$1\u200b")
    .replace(/(github)(?=\.com)/gi, "$1\u200b");

/** changeTitle is the model's title as one short inert line, or `fallback` when it gave none. */
export const changeTitle = (title: string, fallback: string): string =>
  inert(title.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX)).trim() || fallback;

/** commitMessage is the title with a trailer that names the agent and the run. */
export const commitMessage = (title: string, agent: string, run: string): string =>
  `${title}\n\nWboard-Agent: ${agent}\nWboard-Run: ${run}\n`;

/** delivered says whether a commit's message carries the trailer of `run`, or without one, of any run. */
export const delivered = (commit: string, run?: string): boolean =>
  commit
    .split("\n")
    .some((line) => (run === undefined ? /^Wboard-Run: \S+$/.test(line) : line === `Wboard-Run: ${run}`));

/**
 * changeBody is wboard's own lines, which close the task's issue, then the model's description without HTML. Ours come
 * first, so that nothing the model leaves open, such as a code block, takes them in.
 */
export function changeBody(description: string, issue: number, agent: string, run: string): string {
  const text = description.slice(0, BODY_MAX).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const ours = `Closes #${issue}\n\nOpened by wboard for ${agent} (run ${run}).`;
  return [ours, inert(text)].filter(Boolean).join("\n\n");
}
