import { expect, test } from "bun:test";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

interface GlossaryEntry {
  term: string;
  definition: string;
  avoid: string[];
  allowed?: Array<{ name: string; removal: string }>;
  source?: string;
}

const ROOT = join(import.meta.dir, "..");
const GLOSSARY = parse(readFileSync(join(ROOT, "docs/glossary.yml"), "utf8")) as GlossaryEntry[];

const SCAN = [
  "README.md",
  "src/cli",
  "src/commands",
  "src/config",
  "src/host",
  "src/hosted",
  "src/presence",
  "src/web",
  "src/worker",
  "src/mcp",
  "src/core",
  "src/output",
  "docs",
];
// User-visible surfaces for #196 v1 (session/task): explicit files plus docs/README.
const VISIBLE_SCAN = [
  "README.md",
  "docs",
  "src/cli",
  "src/web",
  "src/presence/runners.ts",
  "src/hosted/host-start.ts",
  "src/hosted/session-api.ts",
  "src/worker/internal.ts",
  "src/worker/runs-route.ts",
  "src/worker/start-continue.ts",
  "src/worker/lease-endings.ts",
  "src/worker/session-token.ts",
  "src/core/log/inputs.ts",
];
const SURFACES = ["README.md", "src/cli/help.ts", "src/web/page.html", "src/core", "src/output"];

const filesFor = async (surface: string): Promise<string[]> => {
  if (/\.\w+$/.test(surface)) return [surface];
  const out: string[] = [];
  const glob = surface === "docs" ? "**/*.md" : "**/*.{ts,html}";
  for await (const file of new Bun.Glob(glob).scan(join(ROOT, surface))) out.push(join(surface, file));
  return out;
};

const proseOf = (file: string, line: string, userVisibleOnly: boolean): string => {
  if (file.endsWith(".md")) return line;
  if (userVisibleOnly) {
    return (line.match(/"[^"]* [^"]*"|`[^`]* [^`]*`/g) ?? []).join(" ");
  }
  return (line.match(/\/\*\*?.*|^\s*\*.*|\/\/.*|"[^"]* [^"]*"|`[^`]* [^`]*`/g) ?? []).join(" ");
};

const allowedSession = (prose: string): boolean => {
  if (/[A-Za-z_]session[A-Za-z_]|[A-Za-z_]Session|Session[A-Za-z_]/.test(prose)) return true;
  if (/session[-_]|[-_]session/.test(prose)) return true;
  if (/\bWBOARD_SESSION\b|--session\b|\bsession_id\b|\bsessionId\b/.test(prose)) return true;
  if (/session_…|session_\?/.test(prose)) return true;
  if (/\/v1\/sessions\b|\/internal\/sessions\b/.test(prose)) return true;
  if (/\bsessions\.json\b/.test(prose)) return true;
  if (/\bsession tokens?\b|\bsession cookie\b/i.test(prose)) return true;
  if (/called `sessions`|`sessions` table|`session` key|sessions table/.test(prose)) return true;
  if (/Read `run`, then `session`/.test(prose)) return true;
  if (/#329|#196|#441/.test(prose)) return true;
  if (/\.sessions\b|\bsessions\./.test(prose)) return true;
  if (/holder\.session|card\.spend\.sessions/.test(prose)) return true;
  if (/\/sessions\b/.test(prose)) return true;
  if (/\bMCP session\b/.test(prose)) return true;
  if (/avoid|Avoid|removal|stored or wire|old name/i.test(prose)) return true;
  if (/`session`|"session"|'session'/.test(prose)) return true;
  return false;
};

const allowedTask = (prose: string): boolean => {
  if (/\bWBOARD_TASK\b/.test(prose)) return true;
  if (/[A-Za-z_]task[A-Za-z_]|[A-Za-z_]Task|Task[A-Za-z_]|task[A-Z]/.test(prose)) return true;
  if (/task[-_]|[-_]task/.test(prose)) return true;
  if (/\.task\b|\btask\./.test(prose)) return true;
  if (/\$\{[^}]*\btask\b[^}]*\}/.test(prose)) return true;
  if (/\?task[:=]/.test(prose)) return true;
  if (/\/task\b|[?&]task=|"task"|'task'|`task`/.test(prose)) return true;
  if (/avoid|Avoid|removal|stored or wire|old name/i.test(prose)) return true;
  if (/^\s*\|\s*task\s*\|/.test(prose)) return true;
  return false;
};

const allowedPhase = (prose: string): boolean => {
  if (/[A-Za-z_]phase[A-Za-z_]|[A-Za-z_]Phase|Phase[A-Za-z_]|phase[A-Z]/.test(prose)) return true;
  if (/--phase\b/.test(prose)) return true;
  if (/`phase`/.test(prose)) return true;
  if (/old name|alias|kept for one release|still works for one release|replacing|wire name|#189|compat/i.test(prose))
    return true;
  if (/avoid|Avoid|removal|stored or wire/i.test(prose)) return true;
  return false;
};

const allowedStage = (prose: string): boolean =>
  /old (name|command|key|wire)|alias|Open Factory Spec|#189|avoid|Avoid|removal|stored or wire/i.test(prose);

const allowedRunner = (prose: string): boolean => {
  if (
    /old (name|command|key|wire)|alias|Open Factory Spec|\brunner:|wboard runner|wire name|#220|avoid|Avoid|removal|stored or wire/i.test(
      prose,
    )
  )
    return true;
  if (/\/(v1|api)\/runners?|`runner`|\bsend runner\b/.test(prose)) return true;
  return false;
};

const isAllowed = (term: string, prose: string): boolean => {
  if (term === "run") return allowedSession(prose);
  if (term === "work item") return allowedTask(prose);
  if (term === "activity") return allowedPhase(prose);
  if (term === "column") return allowedStage(prose);
  if (term === "host") return allowedRunner(prose);
  return false;
};

const stripWire = (term: string, text: string): string => {
  if (term === "host") return text.replace(/\/(v1|api)\/runners?|`runner`|\bsend runner\b/g, "");
  if (term === "run")
    return text.replace(
      /\/v1\/sessions\b|\/internal\/sessions\/?|\bsessions\.json\b|WBOARD_SESSION|--session\b|session_id|session_…/g,
      "",
    );
  if (term === "activity") return text.replace(/--phase\b|`phase`/g, "");
  return text;
};

const patternFor = (avoid: string): RegExp => {
  if (avoid === "session") return /\bsessions?\b/i;
  if (avoid === "task") return /\btasks?\b/i;
  if (avoid === "phase") return /\bphases?\b/i;
  if (avoid === "stage") return /\bstages?\b/i;
  if (avoid === "runner") return /\brunners?\b/i;
  return new RegExp(`\\b${avoid}\\b`, "i");
};

/** findViolations returns lines that use an avoided word without an allowlist match. */
export const findViolations = (term: string, avoid: string, files: string[], root = ROOT): string[] => {
  const found: string[] = [];
  const re = patternFor(avoid);
  const userVisibleOnly = avoid === "session" || avoid === "task";
  for (const file of files) {
    // #441 rewrites these docs; allow session/task until that lands.
    const f = file.replace(/\\/g, "/");
    if ((avoid === "session" || avoid === "task") && (f === "docs/ARCHITECTURE.md" || f === "docs/event-log.md"))
      continue;
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      const prose = proseOf(file, line, userVisibleOnly);
      if (!prose) return;
      const stripped = stripWire(term, prose);
      if (re.test(stripped) && !isAllowed(term, prose)) found.push(`${file}:${index + 1}`);
    });
  }
  return found;
};

test("glossary file exists and has required fields", () => {
  expect(Array.isArray(GLOSSARY)).toBe(true);
  for (const entry of GLOSSARY) {
    expect(typeof entry.term).toBe("string");
    expect(typeof entry.definition).toBe("string");
    expect(Array.isArray(entry.avoid)).toBe(true);
    expect(Array.isArray(entry.allowed)).toBe(true);
    for (const a of entry.allowed ?? []) {
      expect(typeof a.name).toBe("string");
      expect(typeof a.removal).toBe("string");
    }
  }
});

test("a planted stale word is caught (negative control)", () => {
  const sample = join(ROOT, "tests", ".tmp-vocab-sample.md");
  writeFileSync(sample, "this session is stale\n");
  try {
    const hits = findViolations("run", "session", ["tests/.tmp-vocab-sample.md"]);
    expect(hits.length).toBeGreaterThan(0);
  } finally {
    try {
      unlinkSync(sample);
    } catch {}
  }
});

for (const entry of GLOSSARY) {
  for (const avoid of entry.avoid) {
    test(`no prose uses "${avoid}" (${entry.term})`, async () => {
      const files: string[] = [];
      const surfaces =
        avoid === "stage" || avoid === "runner"
          ? SURFACES
          : avoid === "session" || avoid === "task"
            ? VISIBLE_SCAN
            : SCAN;
      for (const surface of surfaces)
        for (const file of await filesFor(surface)) if (!files.includes(file)) files.push(file);
      const found = findViolations(entry.term, avoid, files);
      expect(found).toEqual([]);
    });
  }
}
