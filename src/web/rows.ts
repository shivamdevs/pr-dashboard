// One pull request as a row: title and links, review, CI, conversation and next step,
// a menu of links and copy actions, and a details panel.
import { groupById, groupsOf, isMine, prById } from "./data";
import { addToGroupDialog, dependsOnDialog, movePr, removeFromGroup } from "./groupui";
import { ago, avatar, badge, copy, esc, help, icon, n, on, plural, tip, when, type Tone } from "./lib";
import { ciView, dependencies, mergeView, neededBy, nextStep, refOf, refUrl, reviewView, shortRef, STEPS, type Check, type Group, type PR } from "./model";

export const rows = {
  expanded: new Set<string>(),
  selected: new Set<string>(),
};
let redraw = () => {};
export const onRowsChange = (fn: () => void) => (redraw = fn);

export type RowCtx = {
  /** Show the author even for your own PRs. */
  everyone?: boolean;
  /** Show the repository on the row (when the list isn't grouped by it). */
  showRepo?: boolean;
  /** The group this list belongs to: the menu offers to take the PR out of it. */
  group?: Group;
  selectable?: boolean;
  /** Its place in the merge or custom order. */
  position?: number;
  /** Offer to move it: the group is in its custom order. */
  movable?: boolean;
};

const gh = (href: string, inner: string, cls = "", tipText = "") =>
  `<a${cls ? ` class="${cls}"` : ""} href="${esc(href)}" target="_blank" rel="noreferrer"${tipText ? tip(tipText) : ""}>${inner}</a>`;

export function branchLink(repo: string, branch: string, owner = "") {
  return gh(`https://github.com/${repo}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`, `<code>${owner ? `${esc(owner)}:` : ""}${esc(branch)}</code>`, "ref", `${repo}: ${branch}`);
}

// What it depends on (each with whether that has merged) and what depends on it.
function linkChips(p: PR): string {
  const on = dependencies(p).map((d) => {
    const short = shortRef(d.ref, p.repo);
    const state = d.pr?.state;
    const why = d.stacked ? `Stacked: based on ${short}'s branch` : `Depends on ${d.ref}`;
    const now = state === "merged" ? "Merged" : state === "closed" ? "Closed without merging" : state === "open" ? "Still open: merge it first" : "Not loaded";
    return gh(d.pr?.url ?? refUrl(d.ref), `${icon(state === "merged" ? "check" : state === "closed" ? "conflict" : d.stacked ? "stack" : "needs")}${d.stacked ? "on" : "needs"} ${esc(short)}`,
      `chip dep dep-${state ?? "unknown"}`, `${why}${d.pr ? `\n${d.pr.title}` : ""}\n${now}`);
  });
  const by = neededBy(p);
  if (by.length) on.push(`<span class="chip dep"${tip(`Depend on this one:\n${by.join("\n")}`)}>needed by ${by.length === 1 ? esc(shortRef(by[0], p.repo)) : n(by.length)}</span>`);
  return on.join("");
}

export const stateIcon = (p: PR): [string, Tone, string] =>
  p.state === "merged" ? ["merged", "merged", "Merged"] : p.state === "closed" ? ["closed", "critical", "Closed"] : p.draft ? ["draft", "neutral", "Draft"] : ["open", "good", "Open"];

export function prRow(p: PR, ctx: RowCtx): string {
  const rv = reviewView(p);
  const cv = ciView(p);
  const mv = mergeView(p);
  const step = nextStep(p);
  const open = rows.expanded.has(p.id);
  const picked = rows.selected.has(p.id);
  const [si, st, sl] = stateIcon(p);

  const profile = (login: string, inner: string, team = false) => (team ? inner : gh(`https://github.com/${login}`, inner));
  const people = [
    ...p.review.reviews.map((r) =>
      profile(r.login, avatar(r.avatar, r.login, `ring-${r.state === "APPROVED" ? "good" : r.state === "CHANGES_REQUESTED" ? "critical" : "neutral"}`,
        `${r.login}: ${r.state.toLowerCase().replace(/_/g, " ")} ${ago(r.at)}`))),
    ...p.review.requested.map((r) => profile(r.name, avatar(r.avatar, r.name, "ring-pending", `${r.name}${r.team ? " (team)" : ""}: review requested`), r.team)),
  ];
  const c = p.ci.counts;
  const count = (v: number, tone: Tone, ic: string, what: string) =>
    v ? `<span class="tone-${tone}"${tip(`${n(v)} ${what}`)}>${icon(ic)}${n(v)}</span>` : "";
  const ciCounts = [
    count(c.fail, "critical", "x", "failed"),
    count(c.pending, "warning", "clock", "running or queued"),
    count(c.cancelled, "neutral", "cancel", "cancelled"),
    count(c.pass, "good", "check", "passed"),
    count(c.skip + c.neutral, "neutral", "minus", "skipped or neutral"),
  ].join("");
  const threads = p.threads.total
    ? p.threads.unresolved
      ? `<span class="tone-serious">${icon("thread")}</span>${n(p.threads.unresolved)} of ${n(p.threads.total)} open`
      : `<span class="tone-good">${icon("thread")}</span>${plural(p.threads.total, "thread")} resolved`
    : `<span class="muted">${icon("thread")}No threads</span>`;
  const groups = groupsOf(p).filter((g) => g.id !== ctx.group?.id);
  // Only the list's fields so far: the other cells say so rather than show zeros.
  const later = !!p.partial && p.state === "open";
  const loading = `<span class="loading-cell"${tip("On its way from GitHub")}><span class="spin"></span>Loading</span>`;

  return `<article class="pr${open ? " open" : ""}${picked ? " picked" : ""}${later ? " partial" : ""}" data-id="${esc(p.id)}">
    <div class="pr-title-cell">
      ${ctx.selectable ? `<label class="pick"${tip(picked ? "Deselect" : "Select, to group or copy several")}><input type="checkbox" data-action="select" ${picked ? "checked" : ""} aria-label="Select #${p.number}"></label>` : ""}
      ${ctx.movable ? `<button class="grip" data-ref="${esc(refOf(p))}"${tip(`Drag to move ${refOf(p)}, or use the up and down arrow keys`, true)}>${icon("grip")}</button>` : ""}
      ${ctx.position ? `<span class="pos"${tip(`Number ${ctx.position} in this order`)}>${ctx.position}</span>` : ""}
      <span class="state tone-${st}"${tip(sl)}>${icon(si)}</span>
      <div class="pr-text">
        <div class="pr-line">
          ${gh(p.url, esc(p.title), "pr-title")}
          ${gh(p.url, `${ctx.showRepo ? `${esc(p.repo.split("/")[1])}` : ""}#${p.number}`, "num", `${p.repo}#${p.number}`)}
          ${p.draft && p.state === "open" ? `<span class="chip">Draft</span>` : ""}
          <button class="icon-btn reveal" data-action="copy" data-what="link"${tip("Copy link", true)}>${icon("link")}</button>
          ${p.labels.map((l) => gh(`https://github.com/${p.repo}/pulls?q=${encodeURIComponent(`is:pr label:"${l.name}"`)}`, `<i style="background:#${esc(l.color)}"></i>${esc(l.name)}`, "label", `PRs labelled ${l.name} on GitHub`)).join("")}
          ${groups.map((g) => `<a class="chip group-chip" href="/groups/${esc(encodeURIComponent(g.id))}"${tip(`In group ${g.name}`)}>${icon("group")}${esc(g.name)}</a>`).join("")}
        </div>
        <div class="pr-meta">
          ${!isMine(p) || ctx.everyone ? gh(`https://github.com/${p.author.login}`, `${avatar(p.author.avatar, p.author.login, "", "")}${esc(p.author.login)}`, "who", `${p.author.login}'s profile`) : ""}
          <span class="branch">${icon("branch")}${branchLink(p.repo, p.base)} ← ${branchLink(p.headRepo ?? p.repo, p.head, p.headRepo && p.headRepo !== p.repo ? p.headRepo.split("/")[0] : "")}
            <button class="icon-btn reveal" data-action="copy" data-what="branch"${tip("Copy branch name", true)}>${icon("copy")}</button></span>
          ${linkChips(p)}
          <span${tip(`Opened ${when(p.createdAt)}\nUpdated ${when(p.updatedAt)}${p.pushedAt ? `\nLatest commit ${when(p.pushedAt)}` : ""}`)}>updated ${ago(p.updatedAt)}</span>
          <span class="size"${tip(`${plural(p.files, "file")} changed`)}><span class="add">+${n(p.additions)}</span> <span class="del">−${n(p.deletions)}</span></span>
        </div>
      </div>
    </div>
    <div class="cell" data-label="Review">
      ${later ? loading : badge(rv.tone, rv.icon, rv.label)}
      <div class="people">${people.slice(0, 6).join("")}${people.length > 6 ? `<span class="more">+${people.length - 6}</span>` : ""}</div>
    </div>
    <button class="cell ci-cell" data-label="CI" data-action="toggle" aria-expanded="${open}"${tip(open ? "Hide checks" : "Show checks")}>
      ${later ? loading : badge(cv.tone, cv.icon, cv.label)}
      <div class="counts">${ciCounts}</div>
    </button>
    <div class="cell talk" data-label="Conversation">
      ${later ? loading : `<div${tip("Comments, review comments included")}>${icon("comment")}${plural(p.comments, "comment")}</div>
      <div>${threads}</div>`}
    </div>
    <div class="cell next" data-label="Next step">
      ${later ? loading : badge(step.tone, step.icon, step.label, STEPS[step.key]?.help)}
      ${p.state === "open" && !later ? `<div class="muted small sub">${icon(mv.icon, `tone-${mv.tone}`)}${esc(mv.label)}${p.merge.autoMerge ? " · auto-merge" : ""}</div>` : ""}
    </div>
    <div class="row-actions">
      <button class="icon-btn" data-action="menu"${ctx.group ? ` data-group="${esc(ctx.group.id)}"` : ""}${ctx.movable ? " data-movable" : ""}${tip("Open, copy, group and depend on", true)} aria-haspopup="menu">${icon("more")}</button>
      <button class="expand" data-action="toggle"${tip(open ? "Hide details" : "Show details", true)} aria-expanded="${open}">${icon("chevron")}</button>
    </div>
    ${open ? detail(p) : ""}
  </article>`;
}

// What the row's menu and the detail panel offer, in one place.
const ACTIONS: { key: string; icon: string; label: string; short?: string; group: "open" | "copy" }[] = [
  { key: "open", icon: "github", label: "Open on GitHub", group: "open" },
  { key: "files", icon: "files", label: "Files changed", group: "open" },
  { key: "checks", icon: "check", label: "Checks", group: "open" },
  { key: "commits", icon: "commits", label: "Commits", group: "open" },
  { key: "link", icon: "link", label: "Copy link", short: "Link", group: "copy" },
  { key: "markdown", icon: "markdown", label: "Copy as Markdown", short: "Markdown", group: "copy" },
  { key: "ref", icon: "copy", label: "Copy owner/repo#number", short: "owner/repo#number", group: "copy" },
  { key: "branch", icon: "branch", label: "Copy branch name", short: "Branch name", group: "copy" },
  { key: "checkout", icon: "terminal", label: "Copy gh pr checkout", short: "Checkout command", group: "copy" },
];
const openUrl = (p: PR, key: string) => (key === "open" ? p.url : `${p.url}/${key}`);
export const markdownLink = (p: PR) => `[${p.title.replace(/[[\]]/g, "\\$&")} (${p.repo}#${p.number})](${p.url})`;
function copyText(p: PR, what: string): [string, string] {
  switch (what) {
    case "markdown": return [markdownLink(p), "Markdown link"];
    case "ref": return [refOf(p), refOf(p)];
    case "branch": return [p.head, `branch ${p.head}`];
    case "checkout": return [`gh pr checkout ${p.number} --repo ${p.repo}`, "checkout command"];
    default: return [p.url, "link"];
  }
}

function detail(p: PR): string {
  const checks = p.ci.checks;
  const icons: Record<Check["status"], [Tone, string]> = {
    fail: ["critical", "x"], pending: ["warning", "clock"], cancelled: ["neutral", "cancel"], pass: ["good", "check"],
    skip: ["neutral", "minus"], neutral: ["neutral", "minus"],
  };
  return `<div class="detail">
    <section>
      <h3>Checks <span class="muted">${n(p.ci.total)}</span> ${help("The latest run of each check on the latest commit. Re-runs replace earlier runs of the same check.")}</h3>
      ${checks.length ? `<ul class="checks">${checks
        .map((c) => {
          const [tone, ic] = icons[c.status];
          const name = c.url ? gh(c.url, esc(c.name)) : esc(c.name);
          return `<li><span class="tone-${tone}">${icon(ic)}</span>${name}</li>`;
        })
        .join("")}</ul>${p.ci.total > checks.length ? `<p class="muted small">Showing the first ${n(checks.length)}.</p>` : ""}${p.ci.superseded ? `<p class="muted small">${plural(p.ci.superseded, "older run")} of these checks on the same commit not shown.</p>` : ""}` : `<p class="muted">No checks on the latest commit.</p>`}
    </section>
    <section>
      <h3>Reviews</h3>
      ${p.review.reviews.length || p.review.requested.length ? `<ul class="reviews">${[
        ...p.review.reviews.map((r) => `<li>${avatar(r.avatar, r.login, "", "")}<b>${esc(r.login)}</b> <span class="tone-${r.state === "APPROVED" ? "good" : r.state === "CHANGES_REQUESTED" ? "critical" : "neutral"}">${esc(r.state.toLowerCase().replace(/_/g, " "))}</span> <span class="muted">${ago(r.at)}</span></li>`),
        ...p.review.requested.map((r) => `<li>${avatar(r.avatar, r.name, "", "")}<b>${esc(r.name)}</b>${r.team ? ` <span class="muted">team</span>` : ""} <span class="muted">requested</span></li>`),
      ].join("")}</ul>` : `<p class="muted">No reviews or requests yet.</p>`}
      <h3>Open</h3>
      <p class="links">${ACTIONS.filter((a) => a.group === "open")
        .map((a) => gh(openUrl(p, a.key), `${icon(a.icon)}${a.key === "files" ? `Files (${n(p.files)})` : a.key === "open" ? "Conversation" : a.label}`, "btn small"))
        .join("")}</p>
      <h3>Copy</h3>
      <p class="links">${ACTIONS.filter((a) => a.group === "copy")
        .map((a) => `<button class="btn small" data-action="copy" data-what="${a.key}">${icon(a.icon)}${esc(a.short ?? a.label)}</button>`)
        .join("")}</p>
      <p class="muted small">Opened ${ago(p.createdAt)} by ${esc(p.author.login)}${p.pushedAt ? ` · latest commit ${ago(p.pushedAt)}` : ""} · ${esc(p.head)} → ${esc(p.base)}</p>
    </section>
  </div>`;
}

// The selection bar: what to do with several PRs at once.
export function bulkBar(): string {
  const prs = [...rows.selected].map(prById).filter(Boolean) as PR[];
  if (!prs.length) return "";
  return `<div class="bulk" role="region" aria-label="Selected pull requests">
    <b>${plural(prs.length, "pull request")} selected</b>
    <button class="btn small primary" data-action="bulk-group">${icon("group")}Add to group</button>
    <button class="btn small" data-action="bulk-copy" data-what="links">${icon("link")}Copy links</button>
    <button class="btn small" data-action="bulk-copy" data-what="markdown">${icon("checklist")}Copy as checklist</button>
    <button class="btn ghost small" data-action="bulk-clear">${icon("x")}Clear</button>
  </div>`;
}

// ------------------------------------------------------------------- menu --

const menu = document.createElement("div");
menu.className = "menu";
menu.setAttribute("role", "menu");
menu.hidden = true;
document.body.append(menu);
let menuFor: string | null = null;

function openMenu(button: HTMLElement, p: PR, groupId?: string, movable = false) {
  const item = (a: (typeof ACTIONS)[number]) =>
    a.group === "open"
      ? `<a role="menuitem" href="${esc(openUrl(p, a.key))}" target="_blank" rel="noreferrer">${icon(a.icon)}${esc(a.label)}${icon("external", "dim end")}</a>`
      : `<button role="menuitem" data-action="copy" data-what="${a.key}" data-id="${esc(p.id)}">${icon(a.icon)}${esc(a.label)}</button>`;
  const g = groupId ? groupById(groupId) : undefined;
  menu.innerHTML =
    ACTIONS.filter((a) => a.group === "open").map(item).join("") +
    `<hr>` +
    ACTIONS.filter((a) => a.group === "copy").map(item).join("") +
    `<hr><button role="menuitem" data-action="add-to-group" data-id="${esc(p.id)}">${icon("group")}Add to group…</button>` +
    `<button role="menuitem" data-action="depends-on" data-id="${esc(p.id)}"${g ? ` data-group="${esc(g.id)}"` : ""}>${icon("needs")}Depends on…</button>` +
    (g && movable
      ? `<hr>` + ([["top", "top", "Move to top"], ["up", "up", "Move up"], ["down", "down", "Move down"]] as const)
          .map(([to, ic, label]) => `<button role="menuitem" data-action="move" data-to="${to}" data-id="${esc(p.id)}" data-group="${esc(g.id)}">${icon(ic)}${label}</button>`).join("") + `<hr>`
      : "") +
    (g ? `<button role="menuitem" class="danger" data-action="remove-from-group" data-id="${esc(p.id)}" data-group="${esc(g.id)}">${icon("x")}Remove from this group</button>` : "") +
    `<button role="menuitem" data-action="toggle" data-id="${esc(p.id)}">${icon("details")}${rows.expanded.has(p.id) ? "Hide" : "Show"} details</button>`;
  menu.hidden = false;
  menuFor = p.id;
  const r = button.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  menu.style.top = `${r.bottom + 4 + h > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4}px`;
  menu.querySelector<HTMLElement>("[role=menuitem]")?.focus();
}
export function closeMenu() {
  menu.hidden = true;
  menuFor = null;
}
export const menuOpen = () => !menu.hidden;
export function menuKeys(ev: KeyboardEvent): boolean {
  if (menu.hidden) return false;
  const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (ev.key === "Escape") {
    closeMenu();
    ev.preventDefault();
    return true;
  }
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    items[(at + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    return true;
  }
  return false;
}
document.addEventListener("click", (ev) => {
  const t = ev.target as HTMLElement;
  if (!menu.hidden && !t.closest(".menu") && !t.closest("[data-action=menu]")) closeMenu();
  if (t.closest(".menu a")) closeMenu();
});
addEventListener("scroll", closeMenu, { passive: true });
addEventListener("resize", closeMenu);

// ---------------------------------------------------------------- actions --

const rowPr = (t: HTMLElement) => prById(t.dataset.id ?? t.closest<HTMLElement>(".pr")?.dataset.id);

on("toggle", (t) => {
  const id = t.dataset.id ?? t.closest<HTMLElement>(".pr")?.dataset.id;
  if (!id) return;
  rows.expanded.has(id) ? rows.expanded.delete(id) : rows.expanded.add(id);
  closeMenu();
  redraw();
});
on("menu", (t) => {
  const p = rowPr(t);
  if (!p) return;
  if (menuFor === p.id) closeMenu();
  else openMenu(t, p, t.dataset.group, t.hasAttribute("data-movable"));
});
on("copy", (t) => {
  const p = rowPr(t);
  if (p) {
    const [text, label] = copyText(p, t.dataset.what ?? "link");
    copy(text, label);
  }
  closeMenu();
});
on("add-to-group", (t) => {
  const p = rowPr(t);
  closeMenu();
  if (p) addToGroupDialog([refOf(p)]);
});
on("depends-on", (t) => {
  const p = rowPr(t);
  closeMenu();
  if (p) dependsOnDialog(p, groupById(t.dataset.group ?? ""));
});
on("move", (t) => {
  const p = rowPr(t);
  const g = groupById(t.dataset.group ?? "");
  closeMenu();
  if (p && g) movePr(g, refOf(p), t.dataset.to as "top" | "up" | "down");
});
on("remove-from-group", (t) => {
  const p = rowPr(t);
  const g = groupById(t.dataset.group ?? "");
  closeMenu();
  if (p && g) removeFromGroup(g, refOf(p));
});
on("select", (t) => {
  const p = rowPr(t);
  if (!p) return;
  rows.selected.has(p.id) ? rows.selected.delete(p.id) : rows.selected.add(p.id);
  redraw();
});
on("bulk-clear", () => {
  rows.selected.clear();
  redraw();
});
on("bulk-group", () => {
  const prs = [...rows.selected].map(prById).filter(Boolean) as PR[];
  addToGroupDialog(prs.map(refOf), () => {
    rows.selected.clear();
    redraw();
  });
});
on("bulk-copy", (t) => {
  const prs = [...rows.selected].map(prById).filter(Boolean) as PR[];
  if (t.dataset.what === "markdown") copy(checklist(prs), "checklist");
  else copy(prs.map((p) => p.url).join("\n"), plural(prs.length, "link"));
});

// The Markdown checklist for a whole group, merged ones ticked.
export const checklist = (prs: PR[]) => prs.map((p) => `- [${p.state === "merged" ? "x" : " "}] ${markdownLink(p)}`).join("\n");
