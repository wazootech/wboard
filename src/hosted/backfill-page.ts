import { type Flag, type ReportEntry, WHY } from "@/core/scm/backfill.ts";
import type { Report } from "@/hosted/backfill.ts";
import { escapeHtml } from "@/web/html.ts";

const STYLE = `:root{color-scheme:light dark}
body{margin:0;padding:var(--wz-space-3);background:var(--wz-bg);color:var(--wz-text);
font:var(--wz-text-body)/var(--wz-leading-body) var(--wz-font-body)}
main{max-width:36rem;overflow-wrap:anywhere}
article{border-top:var(--wz-border-width) solid var(--wz-line);padding:var(--wz-space-2) 0}
h1,h2,p{margin:0 0 var(--wz-space-1)}h1{font-size:var(--wz-text-h3)}h2{font-size:var(--wz-text-body)}
a,.muted{color:var(--wz-text-muted)}.warn{color:var(--wz-status-error);font-weight:600}`;

const date = (at: number | null) =>
  at === null ? "unknown" : new Date(at).toISOString().slice(0, 16).replace("T", " ");

const CHECK: Record<Flag, string> = {
  renamed: "Check this: GitHub redirects the stored name, so it was renamed or moved.",
  shared: "Check this: another stored name leads to this repository too.",
  unconfirmed: "Check this: no run confirms this.",
};

/** rank orders the list: risky links, then clean links, then refused names. */
const rank = (e: ReportEntry) => (e.refusal ? 2 : e.flags.length > 0 ? 0 : 1);

function entry(e: ReportEntry): string {
  const uses = Object.entries(e.uses).map(([kind, count]) => `${kind.replace("_", " ")} ${count}`);
  const verdict = e.refusal
    ? `<p class="warn">Refused: ${escapeHtml(WHY[e.refusal])}</p>${e.detail ? `<p>${escapeHtml(e.detail)}</p>` : ""}`
    : `<p>Link to <strong>${escapeHtml(e.currentName!)}</strong>, GitHub ID ${escapeHtml(e.id!)}, created ${date(e.createdAt)}.</p>
${e.runs > 0 ? `<p class="muted">Recorded runs that agree: ${e.runs}</p>` : ""}
${e.flags.map((flag) => `<p class="warn">${CHECK[flag]}</p>`).join("")}`;
  return `<article><h2>${escapeHtml(e.name)}</h2>${verdict}
<p class="muted">${escapeHtml(uses.join(", "))}. Oldest ${date(e.oldest)}, newest ${date(e.newest)} (UTC).</p></article>`;
}

/** backfillPage is the dry run as a plain page. */
export function backfillPage(org: string, report: Report): string {
  const unread = Object.entries(report.unreadable).map(
    ([kind, n]) => `${kind}: ${n} records hold a name wboard cannot read`,
  );
  const gaps = [...report.cut, ...unread];
  const links = report.entries.filter((e) => e.decision === "link").length;
  return `<!doctype html><html lang="en" data-wz-density="compact"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>wboard · Repository names</title>
<link rel="stylesheet" href="tokens.css" /><style>${STYLE}</style></head><body><main>
<p><a href="settings">Back to settings</a></p><h1>Repository names in ${escapeHtml(org)}</h1>
<p>A dry run: nothing is stored. ${links} to link, ${report.entries.length - links} refused.</p>
<p>Check each link: a repository renamed to a name after the records looks like one that always had it.</p>
${report.complete ? "" : `<p class="warn">This list is not complete, so it cannot be approved.</p>`}${gaps.map((g) => `<p class="warn">${escapeHtml(g)}</p>`).join("")}
<p class="muted">Not read: message bodies, sealed event text and the cached board, so a name only there is not listed.</p>
<p class="muted">The digest fixes what you approve: storing is refused if any answer here has changed.</p>
<p class="muted">Digest ${report.digest}. <a href="api/backfill">Same data as JSON</a></p>
${report.entries
  .toSorted((a, b) => rank(a) - rank(b))
  .map(entry)
  .join("")}</main></body></html>`;
}
