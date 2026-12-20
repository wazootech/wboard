import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { parseConfig } from "@/config/parse.ts";
import { which } from "@/core/proc/which.ts";

const files =
  (...paths: string[]) =>
  (path: string) =>
    paths.includes(path);

describe("which", () => {
  test("finds a command on PATH off Windows", () => {
    const env = { PATH: "/a:/b" };
    expect(which("gh", env, { platform: "linux", isFile: files("/b/gh") })).toBe("/b/gh");
    expect(which("nope", env, { platform: "linux", isFile: files("/b/gh") })).toBeNull();
  });
  test("tries PATHEXT on Windows", () => {
    const env = { Path: "C:\\a;C:\\b", PATHEXT: ".EXE;.CMD" };
    expect(which("codex", env, { platform: "win32", isFile: files("C:\\b\\codex.CMD") })).toBe("C:\\b\\codex.CMD");
    expect(which("gh", env, { platform: "win32", isFile: files("C:\\a\\gh.EXE", "C:\\b\\gh.CMD") })).toBe(
      "C:\\a\\gh.EXE",
    );
  });
  test("keeps a command that already has an extension", () => {
    const env = { PATH: "C:\\a", PATHEXT: ".EXE" };
    expect(which("x.cmd", env, { platform: "win32", isFile: files("C:\\a\\x.cmd") })).toBe("C:\\a\\x.cmd");
  });
  test("checks a path with a directory as given", () => {
    expect(which("/x/y", {}, { platform: "linux", isFile: files("/x/y") })).toBe("/x/y");
  });
  test("the example config parses the same with the yaml package", () => {
    const text = readFileSync("wboard.example.yml", "utf8");
    expect(parse(text)).toEqual(Bun.YAML.parse(text));
    expect(() => parseConfig(parse(text))).not.toThrow();
  });
});
