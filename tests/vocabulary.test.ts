import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { scanned } from "./vocabulary-scan.ts";

interface Allowed {
  name: string;
  removal: string;
  pattern: string;
  files?: string[];
}

interface GlossaryEntry {
  term: string;
  definition: string;
  avoid: string[];
  allowed: Allowed[];
  source: string;
}

interface SourceFile {
  path: string;
  text: string;
}

const ROOT = join(import.meta.dir, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const GLOSSARY = parse(read("docs/glossary.yml")) as GlossaryEntry[];
const ALLOWED = GLOSSARY.flatMap((entry) => entry.allowed);
const AVOIDED = GLOSSARY.flatMap((entry) => entry.avoid);
// These two are checked only in text a person or an agent reads, not in comments.
const TEXT_ONLY = ["session", "task"];

const sources = async (): Promise<SourceFile[]> => {
  const paths = ["README.md"];
  for (const dir of ["src", "docs"])
    for await (const file of new Bun.Glob("**/*.{ts,html,md}").scan(join(ROOT, dir)))
      paths.push(`${dir}/${file}`.replace(/\\/g, "/"));
  return paths.sort().map((path) => ({ path, text: read(path) }));
};

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** uses returns the places in one file where an avoided word is not covered by an allowed pattern. */
const uses = (word: string, { path, text }: SourceFile): string[] => {
  let prose = scanned(path, text, { comments: !TEXT_ONLY.includes(word) });
  for (const { pattern, files } of ALLOWED) {
    if (files && !files.includes(path)) continue;
    prose = prose.replace(new RegExp(pattern.trim().replace(/ /g, "\\s+"), "gi"), blank);
  }
  const re = new RegExp(`\\b${word.replace(/ /g, "\\s+")}s?\\b`, "gi");
  return [...prose.matchAll(re)].map((found) => {
    const line = prose.slice(0, found.index).split("\n").length;
    return `${path}:${line}: ${text.split("\n")[line - 1]?.trim()}`;
  });
};

test("every glossary term has its fields, and every allowed name its removal issue", () => {
  for (const entry of GLOSSARY) {
    for (const field of [entry.term, entry.definition, entry.source]) expect(field).toBeTruthy();
    expect(Array.isArray(entry.avoid)).toBe(true);
    for (const allowed of entry.allowed) {
      expect(allowed.name).toBeTruthy();
      expect(allowed.pattern).toBeTruthy();
      expect(allowed.removal).toMatch(/^(#\d+|none)$/);
    }
  }
});

for (const word of AVOIDED) {
  test(`no text uses "${word}"`, async () => {
    expect((await sources()).flatMap((file) => uses(word, file))).toEqual([]);
  });
}

// Negative controls: each plants a stale word in a real file and expects the check to report it.
const PLANTS: [name: string, word: string, path: string, planted: string][] = [
  ["a multiline template literal", "session", "src/cli/help.ts", "const x = `Do this:\n  start a session\nnow`;"],
  ["a template after a substitution", "task", "src/cli/help.ts", "const x = `${1} of\n${`a ${2}`} tasks`;"],
  ["a string ending a sentence", "task", "src/cli/help.ts", 'const x = "pick a task.";'],
  ["HTML text", "session", "src/web/settings.html", "<p>\n  start a\n  session\n</p>"],
  ["a visible HTML attribute", "task", "src/web/page.html", '<input placeholder="Task name" />'],
  ["a page script", "session", "src/web/page.html", '<script>\n  const x = "start a session";\n</script>'],
  ["a single-word label", "task", "src/cli/help.ts", 'const x = { label: "task" };'],
  ["a quoted-key label", "task", "src/cli/help.ts", 'const x = { "label": "task" };'],
  ["a title assignment", "task", "src/cli/help.ts", 'title = "task";'],
  ["a textContent assignment", "task", "src/web/page.html", '<script>\n  el.textContent = "task";\n</script>'],
  ["a backtick label", "task", "src/cli/help.ts", "const x = { label: `task` };"],
  ["an input value", "task", "src/web/page.html", '<input value="task" />'],
  ["CSS content", "task", "src/web/page.html", '<style>\n  a::after { content: "task"; }\n</style>'],
  ["a string after a regex following a parenthesis", "task", "src/cli/help.ts", 'if (x) /a"b/.test("a task.");'],
  ["the README", "session", "README.md", "Start a session."],
  ["the event log document", "task", "docs/event-log.md", "Pick a task."],
  ["a comment", "session registry", "src/core/log/inputs.ts", "// the session registry"],
  ["a comment in core", "phase", "src/core/hold.ts", "// the holder's phase"],
  ["a host file", "runner", "src/host/plan.ts", 'const x = "start the runner";'],
  ["a board string", "stage", "src/core/board.ts", 'const x = "the review stage";'],
];

for (const [name, word, path, planted] of PLANTS) {
  test(`a planted "${word}" is caught in ${name}`, () => {
    const file = { path, text: read(path) };
    const found = uses(word, { path, text: `${file.text}\n${planted}\n` });
    expect(found.length).toBe(uses(word, file).length + 1);
  });
}
