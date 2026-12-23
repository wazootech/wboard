/**
 * The text the vocabulary test reads. Each function returns a copy of the file, the same length and with the same line
 * breaks, in which everything that is not scanned is blanked. A word can then be found across lines and reported by line.
 */

/** ScanOptions says what to keep besides string literals and visible HTML text. */
export interface ScanOptions {
  comments: boolean;
}

// A string with no space and no capital is a key, an ID, or a path, not text a person reads.
const NAME_ONLY = /^[a-z0-9_.:/?&=#*|@$-]*$/;
const VISIBLE_ATTRIBUTE = /\b(?:alt|title|placeholder|aria-label|content|label|value)\s*=\s*("[^"]*"|'[^']*')/g;
const REGEX_MAY_FOLLOW = /(?:^|[(,=:[!&|?{};+*%<>~^-]|\b(?:return|typeof|case))\s*$/;
// A string after one of these keys is shown to a person even when it is a single lowercase word.
const TEXT_KEY =
  /\b(?:label|title|text|textContent|innerText|placeholder|description|message|heading|caption)["']?\s*[:=]\s*$/;
const CSS_CONTENT = /\bcontent\s*:\s*("[^"\n]*"|'[^'\n]*')/g;

/**
 * closesStatementHead says whether the text before `end` finishes with the `)` of an if, while, for or with. It counts
 * brackets without skipping strings, so a bracket inside a string can throw it off.
 */
function closesStatementHead(source: string, end: number): boolean {
  let last = end - 1;
  while (last >= 0 && /\s/.test(source[last]!)) last--;
  if (source[last] !== ")") return false;
  let depth = 0;
  for (let i = last; i >= 0; i--) {
    if (source[i] === ")") depth++;
    else if (source[i] === "(" && --depth === 0)
      return /\b(?:if|while|for|with)\s*$/.test(source.slice(Math.max(0, i - 8), i));
  }
  return false;
}

/** codeMask keeps the string and template text of TypeScript or JavaScript, and its comments when asked. */
export function codeMask(source: string, options: ScanOptions): string {
  const out = source.replace(/[^\n]/g, " ").split("");
  const keep = (from: number, to: number): void => {
    for (let i = from; i < to; i++) out[i] = source[i] ?? " ";
  };
  // braces holds the brace depth inside each open `${`.
  const braces: number[] = [];
  let at = 0;

  const quoted = (quote: string): void => {
    const from = at;
    while (at < source.length && source[at] !== quote && source[at] !== "\n") at += source[at] === "\\" ? 2 : 1;
    if (!NAME_ONLY.test(source.slice(from, at)) || TEXT_KEY.test(source.slice(Math.max(0, from - 24), from - 1)))
      keep(from, at);
    at++;
  };
  const template = (): void => {
    const from = at;
    while (at < source.length && source[at] !== "`" && !source.startsWith("${", at)) at += source[at] === "\\" ? 2 : 1;
    const whole = source[from - 1] === "`" && source[at] === "`";
    const labelled = whole && TEXT_KEY.test(source.slice(Math.max(0, from - 25), from - 1));
    if (!whole || labelled || !NAME_ONLY.test(source.slice(from, at))) keep(from, at);
    if (source[at] === "`") {
      at++;
    } else {
      at += 2;
      braces.push(0);
    }
  };
  const comment = (end: string): void => {
    const found = source.indexOf(end, at + 2);
    const to = found < 0 ? source.length : found;
    if (options.comments) keep(at + 2, to);
    at = to + (end === "\n" ? 0 : end.length);
  };
  const regex = (): void => {
    let inClass = false;
    for (at++; at < source.length && source[at] !== "\n" && (inClass || source[at] !== "/"); at++) {
      if (source[at] === "\\") at++;
      else if (source[at] === "[") inClass = true;
      else if (source[at] === "]") inClass = false;
    }
    at++;
  };

  while (at < source.length) {
    const char = source[at] ?? "";
    if (source.startsWith("//", at)) comment("\n");
    else if (source.startsWith("/*", at)) comment("*/");
    else if (
      char === "/" &&
      (REGEX_MAY_FOLLOW.test(source.slice(Math.max(0, at - 12), at)) || closesStatementHead(source, at))
    )
      regex();
    else {
      at++;
      if (char === '"' || char === "'") quoted(char);
      else if (char === "`") template();
      else if (char === "{" && braces.length > 0) braces[braces.length - 1]! += 1;
      else if (char === "}" && braces.length > 0) {
        if (braces[braces.length - 1] === 0) {
          braces.pop();
          template();
        } else braces[braces.length - 1]! -= 1;
      }
    }
  }
  return out.join("");
}

/** htmlMask keeps the text and visible attributes of a page, and the strings of its scripts. */
export function htmlMask(source: string, options: ScanOptions): string {
  const out = source.replace(/[^\n]/g, " ").split("");
  const put = (from: number, text: string): void => {
    for (let i = 0; i < text.length; i++) out[from + i] = text[i] ?? " ";
  };
  const parts = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>([\s\S]*?)<\/\1>|<[^>]*>|[^<]+/g;
  for (const match of source.matchAll(parts)) {
    const [whole, element, body] = match;
    if (element === "script") put(match.index + whole.indexOf(">") + 1, codeMask(body ?? "", options));
    else if (element === "style") {
      const start = match.index + whole.indexOf(">") + 1;
      for (const css of (body ?? "").matchAll(CSS_CONTENT))
        put(start + css.index + css[0].indexOf(css[1]!) + 1, css[1]!.slice(1, -1));
    } else if (whole.startsWith("<!--")) {
      if (options.comments) put(match.index + 4, whole.slice(4, -3));
    } else if (whole.startsWith("<")) {
      for (const attribute of whole.matchAll(VISIBLE_ATTRIBUTE))
        put(match.index + attribute.index + attribute[0].indexOf(attribute[1]!) + 1, attribute[1]!.slice(1, -1));
    } else put(match.index, whole);
  }
  return out.join("");
}

/** scanned returns the part of a file the vocabulary rules apply to. */
export function scanned(path: string, source: string, options: ScanOptions): string {
  if (path.endsWith(".md")) return source;
  if (path.endsWith(".html")) return htmlMask(source, options);
  return codeMask(source, options);
}
