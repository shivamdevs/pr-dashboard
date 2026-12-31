// /groups and /groups/:id: pull requests grouped by the change they're for, often
// across repositories, with how far each change has got.
import { groupById, list, loadRefs, patchGroup, prByRef, showing, store, want } from "../data";
import { SORTS } from "../filters";
import { addPrsDialog, deleteGroupFlow, editGroupDialog, movePr, newGroupDialog, removeFromGroup, setArchived } from "../groupui";
import { ago, badge, copy, el, esc, help, icon, n, on, plural, tip, toast, setHtml } from "../lib";
import { GROUP_SORTS, groupSort, groupStats, mergeOrder, nextStep, refOf, refUrl, sameRef, STEPS, suggestGroups, type Group, type PR } from "../model";
import { current } from "../router";
import { checklist, prRow } from "../rows";

const groupUrl = (g: Group) => `/groups/${encodeURIComponent(g.id)}`;
const stats = (g: Group) => groupStats(g, prByRef, store.refsLoading > 0);
let showArchived = false;
// A group's open PRs, then its merged and closed ones, in the order the page shows them.
function ordered(g: Group, prs: PR[]) {
  const sort = groupSort(g, prs);
  const sorted = sort === "custom" ? prs : sort === "merge" ? mergeOrder(prs) : [...prs].sort(SORTS[sort].compare);
  const done = sorted.filter((p) => p.state !== "open");
  // These say nothing about finished PRs: the latest to finish goes first.
  if (sort === "attention" || sort === "merge") done.sort((a, b) => (b.mergedAt ?? b.closedAt ?? "").localeCompare(a.mergedAt ?? a.closedAt ?? ""));
  return { sort, open: sorted.filter((p) => p.state === "open"), done };
}
const sortTip = (sort: string) =>
  sort === "merge" ? "Dependencies first; PRs that don't depend on each other keep the custom order"
    : sort === "custom" ? "Your own order: drag a row by its handle, or use the ⋯ menu"
    : "Sort within each section";
const dismissed = new Set<string>(JSON.parse(localStorage.getItem("dismissed-suggestions") ?? "[]"));

function progress(s: ReturnType<typeof stats>, total: number) {
  const meant = total - s.closed;
  return `<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${meant}" aria-valuenow="${s.merged}"${tip(`${s.merged} of ${meant} merged${s.closed ? `\n${s.closed} closed without merging (left out)` : ""}`)}>
    <span class="bg-merged" style="width:${(s.progress * 100).toFixed(1)}%"></span></div>`;
}

export function groupCard(g: Group): string {
  const s = stats(g);
  const counts = [
    s.failing ? `<span class="tone-critical"${tip("Failing CI, conflicts or requested changes")}>${icon("x")}${n(s.failing)}</span>` : "",
    s.needYou ? `<span class="tone-serious"${tip("Need something from the author")}>${icon("bolt")}${n(s.needYou)}</span>` : "",
    s.ready ? `<span class="tone-good"${tip("Ready to merge")}>${icon("check")}${n(s.ready)}</span>` : "",
    s.waiting ? `<span class="tone-warning"${tip("Waiting on review or CI")}>${icon("hourglass")}${n(s.waiting)}</span>` : "",
  ].join("");
  return `<a class="group-card${g.archived ? " archived" : ""}" href="${groupUrl(g)}">
    <div class="gc-head">${icon("group", "dim")}<b>${esc(g.name)}</b>${badge(s.status.tone, s.status.icon, s.status.label)}</div>
    ${g.description ? `<p class="gc-desc">${esc(g.description)}</p>` : ""}
    ${progress(s, g.prs.length)}
    <div class="gc-meta"><span>${n(s.merged)} of ${n(g.prs.length - s.closed)} merged</span><span class="counts">${counts}</span></div>
    <div class="gc-repos">${s.repos.slice(0, 4).map((r) => `<span class="chip">${icon("repo")}${esc(r.split("/")[1])}</span>`).join("")}${s.repos.length > 4 ? `<span class="muted small">+${s.repos.length - 4}</span>` : ""}</div>
  </a>`;
}

// ------------------------------------------------------------------ list --

export const groupsPage = {
  title: () => "Groups",
  mount: () => `<header class="page-head">
      <div><h1>${icon("group")}Groups ${help("A group follows one change across repositories, like an API PR, the web PR that uses it and the docs PR. Add PRs from the list's ⋯ menu, by selecting several, or by pasting links. Groups are saved in ~/.config/pr-dashboard/state.json.")}</h1>
      <p class="sub" id="groups-sub"></p></div>
      <div class="actions"><button class="btn primary" data-action="new-group">${icon("plus")}New group</button></div>
    </header>
    <div id="groups"></div>`,

  update() {
    const active = store.groups.filter((g) => !g.archived);
    const archived = store.groups.filter((g) => g.archived);
    const refs = (showArchived ? store.groups : active).flatMap((g) => g.prs);
    showing(refs);
    loadRefs(refs);
    const source = want("open:all").loaded ? list("open:all").prs : want("open:mine").prs;
    const grouped = new Set(store.groups.flatMap((g) => g.prs.map((r) => r.toLowerCase())));
    const suggestions = suggestGroups(source, grouped).filter((s) => !dismissed.has(s.key));
    el("groups-sub").textContent = store.groups.length
      ? `${plural(active.length, "active group")}${archived.length ? `, ${n(archived.length)} archived` : ""}`
      : "";

    const empty = !store.groups.length
      ? `<div class="empty">${icon("group", "big")}<h2>No groups yet</h2>
          <p>Group the pull requests that make up one change, so you can see what's left before it ships.<br>
          Create one here, pick <b>Add to group</b> in a PR's ${icon("more")} menu, or select several PRs in the list.</p>
          <button class="btn primary" data-action="new-group">${icon("plus")}New group</button></div>`
      : "";
    setHtml("groups", `
      ${empty}
      ${active.length ? `<div class="group-cards">${active.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(groupCard).join("")}</div>` : store.groups.length ? `<p class="muted">No active groups.</p>` : ""}
      ${archived.length ? `<section class="block">
        <header class="block-head"><button class="group-toggle" data-action="show-archived" aria-expanded="${showArchived}">${icon("chevron")}${icon("archive", "dim")}Archived <span class="count">${n(archived.length)}</span></button></header>
        ${showArchived ? `<div class="group-cards">${archived.map(groupCard).join("")}</div>` : ""}</section>` : ""}
      ${suggestions.length ? `<section class="block">
        <header class="block-head"><h2>${icon("sparkle")}Suggested ${help("Open pull requests in different repositories that share a branch name or a ticket key like ABC-123, and aren't in a group yet.")}</h2></header>
        <div class="group-cards">${suggestions.slice(0, 8).map((s) => `<div class="suggest">
          <div class="gc-head">${icon(s.key.startsWith("t:") ? "tag" : "branch", "dim")}<b>${esc(s.name)}</b><span class="muted small">${esc(s.why)}</span>
            <button class="icon-btn" data-action="dismiss-suggestion" data-key="${esc(s.key)}"${tip("Dismiss this suggestion", true)}>${icon("x")}</button></div>
          <ul class="suggest-list">${s.prs.map((p) => `<li>${icon(p.draft ? "draft" : "open", p.draft ? "tone-neutral" : "tone-good")}<a href="${esc(p.url)}" target="_blank" rel="noreferrer"${tip(p.title)}>${esc(p.repo.split("/")[1])}#${p.number}</a><span class="muted small ellipsis">${esc(p.title)}</span></li>`).join("")}</ul>
          <button class="btn small" data-action="create-suggested" data-key="${esc(s.key)}">${icon("plus")}Create group</button>
        </div>`).join("")}</div></section>` : ""}`);
  },
};

// ---------------------------------------------------------------- one group --

export const groupPage = {
  title: (id: string) => groupById(id)?.name ?? "Group",
  mount: () => `<nav class="crumbs"><a href="/groups">${icon("back")}Groups</a></nav><div id="group"></div>`,

  update(id: string) {
    const g = groupById(id);
    const box = el("group");
    if (!g) {
      setHtml(box, store.groupsLoaded
        ? `<div class="empty">${icon("group", "big")}<h2>No such group</h2><p>It may have been deleted.</p><a class="btn" href="/groups">${icon("back")}All groups</a></div>`
        : `<div class="empty"><span class="spin"></span>Loading…</div>`);
      return;
    }
    showing(g.prs);
    loadRefs(g.prs);
    const s = stats(g);
    const { sort, open, done } = ordered(g, s.prs);
    const left = Map.groupBy(open, (p) => nextStep(p).key);
    const loading = store.refsLoading > 0;

    setHtml(box, `<header class="page-head">
        <div><h1>${icon("group")}${esc(g.name)} ${badge(s.status.tone, s.status.icon, s.status.label)}${g.archived ? ` <span class="chip">${icon("archive")}Archived</span>` : ""}</h1>
        <p class="sub">${g.description ? esc(g.description) : `<button class="link" data-action="edit-group" data-id="${esc(g.id)}">Add a description</button>`}</p></div>
        <div class="actions">
          <button class="btn primary" data-action="add-prs" data-id="${esc(g.id)}">${icon("plus")}Add pull requests</button>
          <button class="btn icon-only" data-action="copy-urls" data-id="${esc(g.id)}"${tip("Copy the PR URLs as a bullet list", true)}>${icon("link")}</button>
          <button class="btn icon-only" data-action="copy-checklist" data-id="${esc(g.id)}"${tip("Copy as a Markdown checklist (merged ones ticked)", true)}>${icon("checklist")}</button>
          <button class="btn icon-only" data-action="edit-group" data-id="${esc(g.id)}"${tip("Rename or describe", true)}>${icon("edit")}</button>
          <button class="btn icon-only" data-action="archive-group" data-id="${esc(g.id)}"${tip(g.archived ? "Make active again" : "Archive: keep it, out of the way", true)}>${icon(g.archived ? "unarchive" : "archive")}</button>
          <button class="btn icon-only danger-ghost" data-action="delete-group" data-id="${esc(g.id)}"${tip("Delete group…", true)}>${icon("trash")}</button>
        </div>
      </header>

      ${g.prs.length ? `<section class="card summary">
        <div class="summary-top">
          <div class="summary-progress"><span><b>${n(s.merged)} of ${n(g.prs.length - s.closed)}</b> merged ${help("Merged PRs out of those still meant to land. PRs closed without merging are left out.")}</span>
            ${progress(s, g.prs.length)}</div>
          <div class="summary-stats">
            ${[["Open", s.open, "open", "good"], ["Merged", s.merged, "merged", "merged"], ["Closed", s.closed, "closed", "neutral"], ["Need you", s.needYou, "bolt", "serious"], ["To fix", s.failing, "x", "critical"], ["Ready", s.ready, "check", "good"]]
              .map(([label, v, ic, tone]) => `<span class="mini-stat${v ? "" : " zero"}"><span class="tone-${tone}">${icon(ic as string)}</span>${esc(label)}<b>${n(v as number)}</b></span>`).join("")}
          </div>
        </div>
        <div class="summary-repos">${s.repos.map((r) => `<a class="chip" href="https://github.com/${esc(r)}" target="_blank" rel="noreferrer"${tip(`${r} on GitHub`)}>${icon("repo")}${esc(r)}</a>`).join("")}</div>
        ${left.size ? `<div class="whats-left"><h3>What's left ${help("Each open PR's next step, most pressing first.")}</h3><ul>${[...left.keys()]
          .sort((a, b) => STEPS[a].rank - STEPS[b].rank)
          .map((k) => `<li><span class="tone-${STEPS[k].tone}">${icon(STEPS[k].icon)}</span><b>${esc(STEPS[k].name)}</b><span>${left.get(k)!.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noreferrer"${tip(p.title)}>${esc(p.repo.split("/")[1])}#${p.number}</a>`).join(", ")}</span></li>`)
          .join("")}</ul></div>` : ""}
      </section>` : ""}

      ${s.missing.length ? s.missing.map((ref) => {
        const why = store.missing.get(ref.toLowerCase());
        return why || !loading
          ? `<div class="alert">${icon("conflict")}<div><b>Couldn't load ${esc(ref)}</b><br><span class="muted">${esc(why ?? "Not loaded yet")}</span></div>
              <button class="btn small" data-action="drop-ref" data-id="${esc(g.id)}" data-ref="${esc(ref)}">${icon("x")}Remove</button></div>`
          : "";
      }).join("") : ""}

      ${!g.prs.length ? `<div class="empty">${icon("inbox", "big")}<h2>No pull requests in this group yet</h2>
          <p>Add open PRs from the list, or paste links to any PR, merged and closed included.</p>
          <button class="btn primary" data-action="add-prs" data-id="${esc(g.id)}">${icon("plus")}Add pull requests</button></div>` : ""}
      ${!s.prs.length && s.missing.length && loading ? `<div class="empty"><span class="spin"></span>Loading the group's pull requests…</div>` : ""}

      ${s.prs.length > 1 ? `<div class="group-tools"><label class="select"${tip(sortTip(sort))}>${icon("sort")}
        <select id="group-sort" aria-label="Order">${GROUP_SORTS.map((k) => `<option value="${k}"${k === sort ? " selected" : ""}>${k === "merge" ? "Merge order" : k === "custom" ? "Custom order" : SORTS[k].name}</option>`).join("")}</select></label></div>` : ""}
      ${section("Open", "open", open, g, sort)}
      ${section("Merged and closed", "merged", done, g, sort)}
      <p class="muted small foot">Created ${ago(g.createdAt)} · changed ${ago(g.updatedAt)}</p>`);
  },
};

function section(title: string, iconName: string, prs: PR[], g: Group, sort: string) {
  if (!prs.length) return "";
  const numbered = iconName === "open" && (sort === "merge" || sort === "custom");
  return `<section class="group">
    <header class="group-head"><span class="group-name">${icon(iconName, "dim")}<span>${esc(title)}</span></span><span class="count">${n(prs.length)}</span></header>
    <div class="cols"><span>Pull request</span><span>Review</span><span>CI</span><span>Conversation</span><span>Next step</span><span></span></div>
    ${prs.map((p, i) => prRow(p, { everyone: true, showRepo: true, group: g, position: numbered ? i + 1 : undefined, movable: sort === "custom" && prs.length > 1 })).join("")}
  </section>`;
}

// ---------------------------------------------------------------- actions --

const byId = (t: HTMLElement) => groupById(t.dataset.id ?? "");
on("new-group", () => newGroupDialog());
on("add-prs", (t) => {
  const g = byId(t);
  if (g) addPrsDialog(g);
});
on("edit-group", (t) => {
  const g = byId(t);
  if (g) editGroupDialog(g);
});
on("archive-group", (t) => {
  const g = byId(t);
  if (g) setArchived(g, !g.archived);
});
on("delete-group", (t) => {
  const g = byId(t);
  if (g) deleteGroupFlow(g);
});
on("drop-ref", (t) => {
  const g = byId(t);
  if (g && t.dataset.ref) removeFromGroup(g, t.dataset.ref);
});
on("copy-checklist", (t) => {
  const g = byId(t);
  if (!g) return;
  const { open, done } = ordered(g, stats(g).prs);
  const prs = [...open, ...done];
  copy(`**${g.name}**\n\n${checklist(prs)}`, "checklist");
});
// Every PR in the group, in the order shown; ones that couldn't be loaded go last.
on("copy-urls", (t) => {
  const g = byId(t);
  if (!g) return;
  if (!g.prs.length) return toast("This group has no pull requests yet");
  const { prs, missing } = stats(g);
  const { open, done } = ordered(g, prs);
  copy([...[...open, ...done].map((p) => p.url), ...missing.map(refUrl)].map((u) => `- ${u}`).join("\n"), plural(g.prs.length, "PR URL"));
});
document.addEventListener("change", async (ev) => {
  const t = ev.target as HTMLSelectElement;
  if (t.id !== "group-sort") return;
  await patchGroup(current().id, { sort: t.value }).catch((e) => toast(e.message));
  groupPage.update(current().id);
  el("group-sort")?.focus();
});

// Moving PRs in the custom order: drag by the handle (mouse, pen or touch), or the arrow
// keys on it. The rows may be drawn again meanwhile, so a drag goes by reference.
let drag: { ref: string; group: string; x: number; y: number } | null = null;
let scrolling = 0;
const gripOf = (ref: string) => document.querySelector<HTMLElement>(`#group .grip[data-ref="${CSS.escape(ref)}"]`);
function dropAt() {
  if (!drag) return;
  const row = document.elementFromPoint(drag.x, drag.y)?.closest<HTMLElement>("#group .pr");
  const ref = row?.querySelector<HTMLElement>(".grip")?.dataset.ref;
  // Open PRs stay among the open ones, finished ones among the finished.
  if (!row || !ref || row.closest(".group") !== gripOf(drag.ref)?.closest(".group")) return;
  const r = row.getBoundingClientRect();
  return { row, ref, after: drag.y > r.top + r.height / 2 };
}
function markDrop() {
  for (const x of document.querySelectorAll(".drop-before, .drop-after, .dragging")) x.classList.remove("drop-before", "drop-after", "dragging");
  if (!drag) return;
  gripOf(drag.ref)?.closest(".pr")?.classList.add("dragging");
  const at = dropAt();
  if (at && !sameRef(at.ref, drag.ref)) at.row.classList.add(at.after ? "drop-after" : "drop-before");
}
// Near the top or bottom of the window, the page scrolls while the pointer stays there.
function scrollNearEdge() {
  if (!drag) return;
  const edge = 70;
  const by = drag.y < edge ? drag.y - edge : drag.y > innerHeight - edge ? drag.y - innerHeight + edge : 0;
  if (by) {
    scrollBy(0, by / 6);
    markDrop();
  }
  scrolling = requestAnimationFrame(scrollNearEdge);
}
function endDrag() {
  drag = null;
  cancelAnimationFrame(scrolling);
  document.body.classList.remove("is-dragging");
  markDrop();
}
document.addEventListener("pointerdown", (ev) => {
  const grip = (ev.target as HTMLElement).closest?.<HTMLElement>(".grip");
  if (!grip || ev.button !== 0) return;
  drag = { ref: grip.dataset.ref!, group: current().id, x: ev.clientX, y: ev.clientY };
  document.body.classList.add("is-dragging");
  markDrop();
  scrolling = requestAnimationFrame(scrollNearEdge);
});
document.addEventListener("pointermove", (ev) => {
  if (!drag) return;
  drag.x = ev.clientX;
  drag.y = ev.clientY;
  markDrop();
});
document.addEventListener("pointerup", () => {
  if (!drag) return;
  const at = dropAt();
  const { ref, group } = drag;
  endDrag();
  const g = groupById(group);
  if (at && g && !sameRef(at.ref, ref)) movePr(g, ref, at.after ? { after: at.ref } : { before: at.ref });
});
document.addEventListener("pointercancel", endDrag);
document.addEventListener("keydown", async (ev) => {
  if (ev.key === "Escape" && drag) return endDrag();
  const grip = (ev.target as HTMLElement).closest?.<HTMLElement>(".grip");
  const g = grip && groupById(current().id);
  if (!g || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
  ev.preventDefault();
  const ref = grip.dataset.ref!;
  await movePr(g, ref, ev.key === "ArrowUp" ? "up" : "down");
  // The rows were drawn again: stay on the one that moved.
  setTimeout(() => gripOf(ref)?.focus());
});
on("show-archived", () => {
  showArchived = !showArchived;
  groupsPage.update();
});
on("dismiss-suggestion", (t) => {
  dismissed.add(t.dataset.key!);
  localStorage.setItem("dismissed-suggestions", JSON.stringify([...dismissed]));
  groupsPage.update();
});
on("create-suggested", (t) => {
  const source = list("open:all").loaded ? list("open:all").prs : list("open:mine").prs;
  const grouped = new Set(store.groups.flatMap((g) => g.prs.map((r) => r.toLowerCase())));
  const s = suggestGroups(source, grouped).find((x) => x.key === t.dataset.key);
  if (s) newGroupDialog({ name: s.name, refs: s.prs.map(refOf) });
});
