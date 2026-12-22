import type { RepositoryLink } from "@/core/scm/link.ts";
import { escapeHtml } from "@/web/html.ts";

const time = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");
const person = (login: string | null, id: number | null) => `${escapeHtml(login ?? "")} (account ${id})`;

function row(link: RepositoryLink): string {
  const state =
    link.withdrawnAt === null
      ? `<div class="row"><button type="button" data-withdraw="${link.id}">Withdraw</button></div>`
      : `<p class="warn">Withdrawn by ${person(link.withdrawnLogin, link.withdrawnBy)} on ${time(link.withdrawnAt)}. It no longer applies.</p>`;
  return `<article><h2>${escapeHtml(link.name)}</h2><p class="muted">Linked to ${escapeHtml(link.repo)} for records from
${time(link.from)} to ${time(link.to)} (UTC). Approved by ${person(link.approvedLogin, link.approvedBy)} on
${time(link.approvedAt)}.</p>${state}</article>`;
}

/** linksSection is the stored links, as the page shows them. */
export function linksSection(links: RepositoryLink[]): string {
  return `<h2>Stored links</h2>${links.length === 0 ? `<p class="muted">None.</p>` : links.map(row).join("")}`;
}

/**
 * SCRIPT drives the two writes. It sends the cutoff, digest and ticked names, and shows what the server says; the
 * server decides everything.
 */
export const SCRIPT = `(() => {
const $ = (id) => document.getElementById(id);
const ticked = () => [...document.querySelectorAll("input[name=link]")].filter((box) => box.checked);
async function send(path, body) {
  $("result").textContent = "Working…";
  try {
    const response = await fetch(path, { method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", "x-wboard-token": $("stored").dataset.token } });
    const answer = await response.json();
    if (answer.links !== undefined) $("stored").innerHTML = answer.links;
    $("result").textContent = answer.message ?? answer.error;
  } catch {
    $("result").textContent = "No answer. Press again: doing it twice changes nothing.";
  }
}
document.addEventListener("change", () => { if ($("confirm")) $("confirm").hidden = true; });
document.addEventListener("click", async (event) => {
  const { id, dataset } = event.target;
  if (dataset.withdraw) await send("api/backfill/withdraw", { id: Number(dataset.withdraw) });
  if (id === "review") {
    const chosen = ticked();
    const flagged = chosen.filter((box) => box.dataset.flagged).map((box) => box.value);
    $("confirm").hidden = chosen.length === 0;
    $("result").textContent = chosen.length === 0 ? "Nothing is selected." : "";
    $("summary").textContent = "Links to store: " + chosen.length + ". Flagged among them: " +
      (flagged.join(", ") || "none") + ". They cover only records up to " + $("approve").dataset.until + " (UTC).";
  }
  if (id === "store") {
    event.target.disabled = true;
    const { cutoff, digest } = $("approve").dataset;
    await send("api/backfill/approve", { cutoff: JSON.parse(cutoff), digest, names: ticked().map((box) => box.value) });
    event.target.disabled = false;
  }
});
})();`;

/** APPROVE_CONTROLS are the two clicks of an approval. */
export const approveControls = (cutoff: object, until: number, digest: string) =>
  `<div id="approve" data-cutoff="${escapeHtml(JSON.stringify(cutoff))}" data-until="${time(until)}" data-digest="${escapeHtml(digest)}">
<div class="row"><button type="button" id="review">Approve</button></div>
<div id="confirm" hidden><p id="summary"></p><div class="row"><button type="button" id="store">Store these links</button></div></div></div>`;
