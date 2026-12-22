/**
 * smoke_links.ts builds the backfill report in workerd's own SQLite, over everything the other smokes left, then
 * approves a link and withdraws it through its transactions and triggers.
 */

import { signIn } from "./smoke_hosted.ts";

type Report = { entries: { name: string; decision: string }[]; list: string; complete: boolean };

function expect(ok: boolean, what: string): void {
  if (!ok) throw new Error(`links: ${what}`);
}

/** driveLinks drives the report and both writes at `base`, the Worker's root URL without a trailing slash. */
export async function driveLinks(base: string): Promise<void> {
  const cookie = await signIn(base);
  const get = (path: string) => fetch(`${base}/acme${path}`, { headers: { cookie } });
  const text = await (await get("/api/backfill")).text();
  const report = JSON.parse(text) as Report;
  const linked = report.complete && report.entries.some((e) => e.name === "acme/app" && e.decision === "link");
  expect(linked, `no complete report with a link: ${text}`);
  const page = await get("/backfill");
  expect(page.status === 429, "a second report within a minute was not refused");
  const token = /data-token="([^"]+)"/.exec(await page.text())?.[1] ?? "";
  const origin = new URL(base).origin;
  const headers = { cookie, origin, "content-type": "application/json", "x-wboard-token": token };
  const post = async (path: string, body: object) => {
    const sent = { method: "POST", headers, body: JSON.stringify(body) };
    const response = await fetch(`${base}/acme/api/backfill/${path}`, sent);
    return `${response.status} ${await response.text()}`;
  };
  const names = ["acme/app"];
  const approved = await post("approve", { list: report.list, names, acknowledged: names });
  expect(approved.startsWith("200") && approved.includes("New links: 1"), `no approval: ${approved}`);
  const withdrawn = await post("withdraw", { id: 1 });
  expect(
    withdrawn.startsWith("200") && withdrawn.includes("Withdrawn by") && withdrawn.includes("Links withdrawn: 1"),
    `no withdrawal: ${withdrawn}`,
  );
}
