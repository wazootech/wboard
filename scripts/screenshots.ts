/**
 * Draws the README screenshots of the web view from a made-up board, in dark and light, through headless Chrome. Run
 * with `bun run screenshots` from the repository root. Set CHROME to the browser's path when it is not in the usual
 * place.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@/web/server.ts";
import { DEMO_RUNNERS, demoBoard } from "./screenshots/demo.ts";

const OUT = "docs/screenshots";
const WINDOW = { width: 1840, height: 320 };

const CHROMES: Record<string, string[]> = {
  win32: [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ],
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  linux: ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
};

async function findChrome(): Promise<string> {
  for (const path of [process.env.CHROME ?? "", ...(CHROMES[process.platform] ?? [])]) {
    if (path && (await Bun.file(path).exists())) return path;
  }
  throw new Error("no Chrome found: set CHROME to its path");
}

/** Saves a screenshot of `url` with the page's color scheme set, so the web view shows its dark or light theme. */
async function shoot(chrome: string, url: string, scheme: "dark" | "light", file: string): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), "wboard-shot-"));
  const args = [
    "--headless",
    "--disable-gpu",
    "--hide-scrollbars",
    `--user-data-dir=${profile}`,
    `--blink-settings=preferredColorScheme=${scheme === "dark" ? 0 : 1}`,
    `--window-size=${WINDOW.width},${WINDOW.height}`,
    "--force-device-scale-factor=2",
    // A fixed wait: --virtual-time-budget never ends while the page's event stream is open.
    "--timeout=3000",
    `--screenshot=${join(process.cwd(), file)}`,
    url,
  ];
  const run = Bun.spawn([chrome, ...args], { stdout: "ignore", stderr: "ignore" });
  const code = await run.exited;
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  if (code !== 0 || !(await Bun.file(file).exists())) throw new Error(`Chrome failed on ${file}`);
}

const columns = demoBoard(Date.now());
const actions = {
  token: "demo",
  runners: async () => DEMO_RUNNERS,
  start: async () => {
    throw new Error("the screenshot board does not start sessions");
  },
};
await Bun.write(`${OUT}/.keep`, "");
const server = serve({ board: async () => columns, actions }, 0);
try {
  const chrome = await findChrome();
  for (const scheme of ["dark", "light"] as const) await shoot(chrome, server.url, scheme, `${OUT}/web-${scheme}.png`);
} finally {
  server.stop();
  await rm(`${OUT}/.keep`, { force: true });
}
console.log(`wrote ${OUT}/web-dark.png and web-light.png`);
