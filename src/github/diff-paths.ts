import { GitHubError } from "@/github/client.ts";

const ESCAPES: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, "\\": 92 };

/** unquote decodes a path Git quoted: C escapes and octal bytes inside double quotes. */
function unquote(quoted: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < quoted.length; i++) {
    const c = quoted[i] ?? "";
    const octal = /^[0-3][0-7]{2}/.exec(quoted.slice(i + 1, i + 4))?.[0];
    if (c !== "\\") bytes.push(...new TextEncoder().encode(c));
    else if (octal) {
      bytes.push(Number.parseInt(octal, 8));
      i += 3;
    } else {
      bytes.push(ESCAPES[quoted[i + 1] ?? ""] ?? 92);
      i++;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

const HEADER = /^("(?:[^"\\]|\\.)*"|a\/\S.*?) ("(?:[^"\\]|\\.)*"|b\/.+)$/;

/** pathsOf lists the files a diff touches. It throws on a header it cannot read, never silently skipping a file. */
export function pathsOf(diff: string): string[] {
  const paths = new Set<string>();
  const side = (raw: string): string => (raw.startsWith('"') ? unquote(raw.slice(1, -1)) : raw).slice(2);
  for (const line of diff.split("\n")) {
    if (!line.startsWith("diff --git ")) continue;
    const m = HEADER.exec(line.slice("diff --git ".length));
    if (!m) throw new GitHubError("a diff header could not be read");
    paths.add(side(m[1] ?? ""));
    paths.add(side(m[2] ?? ""));
  }
  return [...paths];
}
