/**
 * Draws the README screenshots of the web view from a made-up board, in dark and light, through headless Chrome. Run
 * with `bun run screenshots` from the repository root. Set CHROME to the browser's path when it is not in the usual
 * place.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTerms } from "@/core/delegation/start-terms.ts";
import { SETTINGS, TOKENS } from "@/web/assets.ts";
import { serve } from "@/web/server.ts";
import { DEMO_RUNNERS, demoBoard } from "./screenshots/demo.ts";

const OUT = "docs/screenshots";
const WINDOW = { width: 1840, height: 380 };
const SETTINGS_WINDOW = { width: 900, height: 1300 };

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
async function shoot(
  chrome: string,
  url: string,
  scheme: "dark" | "light",
  file: string,
  size = WINDOW,
): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), "wboard-shot-"));
  const args = [
    "--headless",
    "--disable-gpu",
    "--hide-scrollbars",
    `--user-data-dir=${profile}`,
    `--blink-settings=preferredColorScheme=${scheme === "dark" ? 0 : 1}`,
    `--window-size=${size.width},${size.height}`,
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
  // Made-up terms, so the cloud cards show their line.
  terms: async ({ task }: { task: string }) => {
    const result = startTerms({
      task,
      model: "claude-sonnet-5-5",
      models: ["claude-sonnet-5-5"],
      payer: "org",
      budgetCents: 300,
      profile: "prof_demo",
      now: Date.now(),
    });
    return result.ok ? result.view : { fix: "the demo board shows no terms" };
  },
  start: async () => {
    throw new Error("the screenshot board does not start sessions");
  },
  message: async () => {
    throw new Error("the screenshot board does not send messages");
  },
};
await Bun.write(`${OUT}/.keep`, "");
const server = serve({ board: async () => columns, actions }, 0);
// The settings page as a signed-in member sees it, from made-up answers. octocat is GitHub's own sample account.
const SETTINGS_API: Record<string, unknown> = {
  "/demo/api/credentials": { anthropic: { connected: true, canConnect: true, orgKey: true, payer: "org" } },
  "/demo/api/models": {
    payer: "org",
    default: "claude-sonnet-5-5",
    models: [
      { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    ],
  },
  "/demo/api/connect": {
    line: "claude mcp add --scope user --transport http wboard https://board.example/demo/mcp",
    connected: false,
  },
  "/demo/api/preferences": { model: null, payWith: "org" },
  "/demo/api/bindings": {
    person: {
      default: "org",
      bindings: [
        { id: "anthropic", provider: "anthropic", adapter: "managed-agents", payer: "personal", removable: true },
        { id: "org", provider: "anthropic", adapter: "managed-agents", payer: "org", removable: false },
      ],
    },
    org: { default: null, bindings: [] },
  },
  "/demo/api/start-plan": {
    backend: "Claude Managed Agents",
    model: "claude-sonnet-5-5",
    payer: "org",
    payerName: "the org's key",
    payLabel: "the org's key pays",
    asks: false,
    ready: true,
  },
};
const settings = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/demo/tokens.css") return new Response(TOKENS, { headers: { "content-type": "text/css" } });
    if (pathname in SETTINGS_API) return Response.json(SETTINGS_API[pathname]);
    const html = SETTINGS.replace("__WBOARD_TOKEN__", "demo").replace("__WBOARD_LOGIN__", "octocat");
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
try {
  const chrome = await findChrome();
  for (const scheme of ["dark", "light"] as const) {
    await shoot(chrome, server.url, scheme, `${OUT}/web-${scheme}.png`);
    const page = `http://127.0.0.1:${settings.port}/demo/settings`;
    await shoot(chrome, page, scheme, `${OUT}/settings-${scheme}.png`, SETTINGS_WINDOW);
  }
} finally {
  server.stop();
  settings.stop(true);
  await rm(`${OUT}/.keep`, { force: true });
}
console.log(`wrote ${OUT}/web-dark.png, web-light.png, settings-dark.png and settings-light.png`);
