import { whyOf } from "@/core/scm/backfill-refusal.ts";
import { providerRules } from "@/core/scm/naming.ts";
import type { Flag, ReportEntry } from "@/core/scm/backfill.ts";
import type { RepositoryLink } from "@/core/scm/link.ts";
import type { Report } from "@/hosted/backfill.ts";
import { approveControls, linksSection, SCRIPT } from "@/hosted/backfill-links-page.ts";
import { escapeHtml } from "@/web/html.ts";

const STYLE = `:root{color-scheme:light dark}
body{margin:0;padding:var(--wz-space-3);background:var(--wz-bg);color:var(--wz-text);
font:var(--wz-text-body)/var(--wz-leading-body) var(--wz-font-body)}
main{max-width:36rem;overflow-wrap:anywhere}
article{border-top:var(--wz-border-width) solid var(--wz-line);padding:var(--wz-space-2) 0}
h1,h2,p{margin:0 0 var(--wz-space-1)}h1{font-size:var(--wz-text-h3)}h2{font-size:var(--wz-text-body)}
label{display:block}#confirm{margin:var(--wz-space-2) 0}
a,.muted{color:var(--wz-text-muted)}.warn{color:var(--wz-status-error);font-weight:600}`;

const date = (at: number | null) =>
  at === null ? "unknown" : new Date(at).toISOString().slice(0, 16).replace("T", " ");

/** CHECK are the warnings a person should act on. */
const CHECK: Partial<Record<Flag, (label: string) => string>> = {
  renamed: (label) => `Check this: ${label} redirects the stored name, so it was renamed or moved.`,
  shared: () => "Check this: another stored name leads to this repository too.",
};

/** NOTES say that wboard's own evidence for a link does not reach its oldest record. */
const NOTES: Partial<Record<Flag, string>> = {
  unconfirmed: "Not confirmed: approve only if this name always meant this repository.",
  confirmed_since: "Not confirmed: approve only if this name always meant this repository.",
};

const risky = (e: ReportEntry) => e.flags.some((flag) => CHECK[flag] !== undefined);

/** rank orders the list: links to check, then other links, then refused names. */
const rank = (e: ReportEntry) => (e.refusal ? 2 : risky(e) ? 0 : 1);

/** records says how many records of a kind use a name, such as "5 run records". */
function records([kind, count]: [string, number]): string {
  return `${count} ${kind.replace("_", " ").replace(/s$/, "")} record${count === 1 ? "" : "s"}`;
}

const unconfirmed = (e: ReportEntry) => e.flags.some((flag) => NOTES[flag] !== undefined);

/** storedFor is the stored links of an entry's name on its provider instance. */
const storedFor = (e: ReportEntry, links: RepositoryLink[]) =>
  links.filter((l) => l.name === e.name && l.kind === e.provider.kind && l.instance === e.provider.instance);
const linked = (e: ReportEntry, links: RepositoryLink[]) => storedFor(e, links).find((l) => l.withdrawnAt === null);

/**
 * box is a link's checkbox, ticked only when nothing is in doubt. A name with a stored link shows that instead, and one
 * withdrawn before starts unticked.
 */
function box(e: ReportEntry, approvable: boolean, links: RepositoryLink[]): string {
  if (e.refusal) return "";
  const active = linked(e, links);
  if (active) {
    const other = active.providerId === e.id ? "" : " For another repository than this: withdraw that link first.";
    return `<p><strong>Already stored</strong>, for records up to ${date(active.to)} (UTC).${other}</p>`;
  }
  if (!approvable) return "";
  const withdrawn = storedFor(e, links).length > 0;
  const marks = [
    risky(e) ? "data-flagged" : "",
    unconfirmed(e) ? "data-unconfirmed" : "",
    withdrawn ? "data-withdrawn" : "",
  ].filter(Boolean);
  const state = marks.length > 0 ? marks.map((mark) => `${mark}="1"`).join(" ") : "checked";
  const before = withdrawn ? `<p class="warn">Withdrawn before. Tick it only to link it again.</p>` : "";
  return `${before}<label><input type="checkbox" name="link" value="${escapeHtml(e.name)}" ${state} /> Approve this link</label>`;
}

/** controls are the approval buttons, when anything on the page can be ticked. */
function controls(report: Report, links: RepositoryLink[], list: string | undefined): string {
  if (list === undefined) return "";
  const open = report.entries.filter((e) => !e.refusal && !linked(e, links));
  if (open.length === 0) return "";
  const bulk = open.filter((e) => unconfirmed(e) && !risky(e) && storedFor(e, links).length === 0);
  return approveControls(list, report.cutoff.at, bulk.length);
}

function entry(e: ReportEntry, approvable: boolean, links: RepositoryLink[]): string {
  const { label } = providerRules(e.provider);
  const flags = e.flags.map((flag) => {
    const muted = NOTES[flag];
    return muted ? `<p class="muted">${muted}</p>` : `<p class="warn">${CHECK[flag]!(label)}</p>`;
  });
  const verdict = e.refusal
    ? `<p class="warn">Refused: ${escapeHtml(whyOf(label)[e.refusal])}</p>${e.detail ? `<p>${escapeHtml(e.detail)}</p>` : ""}`
    : `<p>Link to <strong>${escapeHtml(e.currentName!)}</strong>, GitHub ID ${escapeHtml(e.id!)}, created ${date(e.createdAt)}.</p>
${e.runs > 0 ? `<p class="muted">Recorded runs that agree: ${e.runs}</p>` : ""}
${flags.join("")}`;
  return `<article><h2>${escapeHtml(e.name)}</h2>${verdict}${box(e, approvable, links)}
<p class="muted">${escapeHtml(Object.entries(e.uses).map(records).join(", "))}. Oldest ${date(e.oldest)}, newest ${date(e.newest)} (UTC).</p>${e.refusal ? "<p>Nothing to do: it stays unlinked.</p>" : ""}</article>`;
}

/** shell is the page around `body`, with the stored links and what drives the writes. */
function shell(body: string, links: RepositoryLink[], csrf: string): string {
  return `<!doctype html><html lang="en" data-wz-density="compact"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>wboard · Repository names</title>
<link rel="stylesheet" href="tokens.css" /><style>${STYLE}</style></head><body><main>
<p><a href="settings">Back to settings</a></p>${body}
<p id="result" role="status"></p><section id="stored" data-token="${escapeHtml(csrf)}">${linksSection(links)}</section>
</main><script>${SCRIPT}</script></body></html>`;
}

/** tooSoonPage says why there is no report yet. */
export function tooSoonPage(message: string, links: RepositoryLink[], csrf: string): string {
  return shell(`<h1>Repository names</h1><p>${escapeHtml(message)}</p>`, links, csrf);
}

/** backfillPage is the dry run as a plain page, which carries its own JSON so that saving it asks for nothing more. */
export function backfillPage(
  org: string,
  report: Report,
  links: RepositoryLink[],
  csrf: string,
  list?: string,
): string {
  const unread = Object.entries(report.unreadable).map(
    ([kind, n]) => `${kind}: ${n} records hold a name wboard cannot read`,
  );
  const gaps = [...report.cut, ...unread];
  const proposed = report.entries.filter((e) => e.decision === "link");
  const older = proposed.filter((e) => e.flags.some((flag) => NOTES[flag] !== undefined)).length;
  return shell(
    `<h1>Repository names in ${escapeHtml(org)}</h1>
<p>Nothing is stored until you approve. ${proposed.length} to link, ${report.entries.length - proposed.length} refused.</p>
<p><strong>${older} of ${proposed.length} links have no evidence for their older records, from before wboard's registry started. For those, you must know that the name has always meant this repository.</strong></p>
${report.complete ? "" : `<p class="warn">This list is not complete, so it cannot be approved.</p>`}${gaps.map((g) => `<p class="warn">${escapeHtml(g)}</p>`).join("")}
<p class="muted">Not read: message bodies, sealed event text and the cached board, so a name only there is not listed.</p>
<p class="muted">The digest fixes what you approve: storing is refused if any answer here has changed.</p>
<p class="muted">Digest ${report.digest}. <a download="backfill.json" href="data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(report))}">Download this report as JSON</a></p>
${report.entries
  .toSorted((a, b) => rank(a) - rank(b))
  .map((e) => entry(e, report.complete, links))
  .join("")}
${controls(report, links, report.complete ? list : undefined)}`,
    links,
    csrf,
  );
}
