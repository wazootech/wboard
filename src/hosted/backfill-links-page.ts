import type { RepositoryLink } from "@/core/scm/link.ts";
import { providerRules } from "@/core/scm/naming.ts";
import { escapeHtml } from "@/web/html.ts";

const time = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");
const person = (login: string | null, id: number | null) => `${escapeHtml(login ?? "")} (account ${id})`;

function row(link: RepositoryLink): string {
  const state =
    link.withdrawnAt === null
      ? `<div class="row"><button type="button" data-withdraw="${link.id}" data-provider="${escapeHtml(providerRules(link).label)}">Withdraw</button></div>`
      : `<p class="warn">Withdrawn by ${person(link.withdrawnLogin, link.withdrawnBy)} on ${time(link.withdrawnAt)}. It no longer applies.</p>`;
  return `<article><h2>${escapeHtml(link.name)}</h2><p class="muted">Linked to <strong>${escapeHtml(link.repoName)}</strong>,
GitHub ID ${escapeHtml(link.providerId)}, for records from ${time(link.from)} to ${time(link.to)} (UTC). Approved by
${person(link.approvedLogin, link.approvedBy)} on ${time(link.approvedAt)}.</p>${state}</article>`;
}

/** linksSection is the stored links, as the page shows them. */
export function linksSection(links: RepositoryLink[]): string {
  return `<h2>Stored links</h2>${links.length === 0 ? `<p class="muted">None.</p>` : links.map(row).join("")}`;
}

/**
 * SCRIPT drives the two writes. It sends the list's handle and the ticked names, and shows what the server says; the
 * server decides everything.
 */
export const SCRIPT = `(() => {
const $ = (id) => document.getElementById(id);
const boxes = () => [...document.querySelectorAll("input[name=link]")];
const ticked = () => boxes().filter((box) => box.checked);
const doubted = (box) => box.dataset.flagged || box.dataset.unconfirmed;
const named = (list) => list.map((box) => box.value).join(", ") || "none";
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
  if (dataset.withdraw && !dataset.sure) {
    dataset.sure = "1";
    event.target.textContent = "Confirm: withdraw every link for this name and repository";
    $("result").textContent = "If " + dataset.provider + " no longer shows the repository, this link cannot be approved again.";
  } else if (dataset.withdraw) await send("api/backfill/withdraw", { id: Number(dataset.withdraw) });
  if (id === "tick") {
    for (const box of boxes())
      if (box.dataset.unconfirmed && !box.dataset.flagged && !box.dataset.withdrawn) box.checked = true;
    $("confirm").hidden = true;
  }
  if (id === "review") {
    const chosen = ticked();
    const unconfirmed = chosen.filter((box) => box.dataset.unconfirmed);
    $("confirm").hidden = chosen.length === 0;
    $("result").textContent = chosen.length === 0 ? "Nothing is selected." : "";
    $("summary").textContent = "Links to store: " + chosen.length + ". Flagged among them: " +
      named(chosen.filter((box) => box.dataset.flagged)) + ". Not confirmed among them (" + unconfirmed.length +
      "): " + named(unconfirmed) + ". They cover only records up to " + $("approve").dataset.until + " (UTC).";
  }
  if (id === "store") {
    event.target.disabled = true;
    const chosen = ticked();
    await send("api/backfill/approve", { list: $("approve").dataset.list,
      names: chosen.map((box) => box.value), acknowledged: chosen.filter(doubted).map((box) => box.value) });
    event.target.disabled = false;
  }
});
})();`;

/** approveControls are the two clicks of an approval, and the one that ticks every name not confirmed. */
export function approveControls(list: string, until: number, unconfirmed: number): string {
  const bulk = `<div class="row"><button type="button" id="tick">Tick all ${unconfirmed} not confirmed: I know these names always meant these repositories</button></div>`;
  return `<div id="approve" data-list="${escapeHtml(list)}" data-until="${time(until)}">
${unconfirmed > 0 ? bulk : ""}<div class="row"><button type="button" id="review">Approve</button></div>
<div id="confirm" hidden><p id="summary"></p><div class="row"><button type="button" id="store">Store these links</button></div></div></div>`;
}
