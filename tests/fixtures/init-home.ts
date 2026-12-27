import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const WINDOWS = process.platform === "win32";

/** A claude that logs its arguments and remembers one MCP server, as `claude mcp get` and `add` do. */
const CLAUDE = `const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), at = (name) => path.join(__dirname, name);
fs.appendFileSync(at("claude.log"), args.join(" ") + "\\n");
if (args[1] === "get") process.exit(fs.existsSync(at("registered")) ? 0 : 1);
if (fs.existsSync(at("refuse"))) { console.error("claude says no"); process.exit(1); }
fs.writeFileSync(at("registered"), "");
`;

/** A wboard that answers, or refuses init's options as versions without init do. */
const WBOARD = `process.exit(require("node:fs").existsSync(require("node:path").join(__dirname, "old")) ? 2 : 0);
`;

/** An npm that "installs" wboard into the bin folder. */
const NPM = `const fs = require("node:fs"), path = require("node:path");
fs.writeFileSync(path.join(__dirname, "npm.log"), process.argv.slice(2).join(" "));
fs.rmSync(path.join(__dirname, "old"), { force: true });
fs.copyFileSync(path.join(__dirname, "new"), path.join(__dirname, process.platform === "win32" ? "wboard.cmd" : "wboard"));
`;

/** initHome is a throwaway home folder, and a PATH with only the fake programs a test adds to it. */
export function initHome() {
  const home = mkdtempSync(join(tmpdir(), "wboard-init-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  const at = (name: string) => join(bin, name);
  // Off Windows there is no `node` on this PATH, so wboard is run by Bun.
  if (!WINDOWS) symlinkSync(process.execPath, join(bin, "bun"));
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    PATH: bin,
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    SystemRoot: process.env.SystemRoot ?? "",
    TEMP: tmpdir(),
  };
  /** script puts a runnable program called `name` in the bin folder, as the file `file` when it should not be found. */
  const script = (name: string, body: string, file = WINDOWS ? `${name}.cmd` : name) => {
    if (!WINDOWS) return writeFileSync(at(file), `#!${process.execPath}\n${body}`, { mode: 0o755 });
    // An npm shim, which wboard runs as `node.exe <name>.js`. Bun acts as Node under that name.
    writeFileSync(at(`${name}.js`), body);
    writeFileSync(at(file), `"%_prog%"  "%dp0%\\${name}.js" %*\r\n`);
    if (!existsSync(at("node.exe"))) linkSync(process.execPath, at("node.exe"));
  };
  return {
    home,
    bin,
    env,
    config: join(home, ".config", "wboard", "wboard.yml"),
    settings: join(home, ".claude", "settings.json"),
    read,
    log: () => read(at("claude.log")).trim().split("\n"),
    /** wboard is one installed for good; `old` is one from before init. */
    wboard(old = false) {
      script("wboard", WBOARD);
      if (old) writeFileSync(at("old"), "");
    },
    refuse: () => writeFileSync(at("refuse"), ""),
    claude: () => script("claude", CLAUDE),
    npm() {
      script("wboard", WBOARD, "new");
      writeFileSync(at("npm-cli.js"), NPM);
      return { npm_execpath: at("npm-cli.js") };
    },
    /** run runs `wboard init` with no terminal, and GitHub answered from memory. */
    async run(args: string[] = [], extra: Record<string, string> = {}) {
      const argv = ["--preload", resolve("scripts/stub_github.mjs"), resolve("src/cli.ts"), "init", ...args];
      const ran = Bun.spawn([process.execPath, ...argv], {
        cwd: home,
        env: { ...env, GITHUB_TOKEN: "t-ada", ...extra },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err] = await Promise.all([new Response(ran.stdout).text(), new Response(ran.stderr).text()]);
      return { code: await ran.exited, out, err };
    },
    remove: () => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}
