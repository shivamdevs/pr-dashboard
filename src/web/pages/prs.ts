// /prs: the pull requests in the tracked repositories, filtered, sorted and grouped.
import { groupsOf, list, showing, store, want, type ListKey } from "../data";
import {
  activeChips, AGE, applyFilters, CI, filterCount, fromQuery, NO_FILTERS, QUICK, REVIEW, savedQuery, saveFilters, toQuery, type Filters,
} from "../filters";
import { avatar, el, esc, help, icon, n, on, plural, tip, setHtml } from "../lib";
import { nextStep, refOf, STEPS, type PR } from "../model";
import { current, setQuery, type Route } from "../router";
import { bulkBar, prRow, rows, stackIndex } from "../rows";

const collapsed = new Set<string>(JSON.parse(localStorage.getItem("collapsed") ?? "[]"));
let panelOpen = false;

const filters = () => fromQuery(current().query);
export function setFilters(patch: Partial<Filters>, replace = false) {
  const f = { ...filters(), ...patch };
  saveFilters(f);
  setQuery(toQuery(f), replace);
}
const key = (f: Filters): ListKey => `${f.state}:${f.who}`;

export const prsPage = {
  title: () => "Pull requests",
  mount(): string {
    // /prs on its own opens with the filters used last time.
    if (!location.search && savedQuery()) history.replaceState(null, "", `/prs?${savedQuery()}`);
    rows.selected.clear();
    return `<header class="page-head">
        <div><h1>${icon("open")}Pull requests ${help("Pull requests in the repositories you track. The filters live in the address bar, so a reload or a shared link keeps them, and the last ones you used come back next time.")}</h1>
        <p class="sub" id="prs-sub"></p></div>
      </header>
      <div class="toolbar">
        <label class="search"><span class="i-slot">${icon("search")}</span>
          <input type="search" id="search" placeholder="Search title, number, branch, author or label" aria-label="Search pull requests" autocomplete="off" />
          <kbd${tip("Press / to search")}>/</kbd>
        </label>
        <div class="toolbar-row">
          <div class="seg" role="group" aria-label="Author" id="who">
            <button data-action="set" data-k="who" data-v="mine"${tip("Pull requests opened by any of your gh accounts")}>${icon("user")}Mine</button>
            <button data-action="set" data-k="who" data-v="all"${tip("Everyone's pull requests in the tracked repositories")}>${icon("users")}Everyone</button>
          </div>
          <div class="seg" role="group" aria-label="State" id="state">
            <button data-action="set" data-k="state" data-v="open">${icon("open")}Open</button>
            <button data-action="set" data-k="state" data-v="merged"${tip("The latest 50 merged")}>${icon("merged")}Merged</button>
            <button data-action="set" data-k="state" data-v="closed"${tip("The latest 50 closed without merging")}>${icon("closed")}Closed</button>
          </div>
          <button class="btn" id="filter-btn" data-action="filters" aria-haspopup="dialog" aria-expanded="false"${tip("Filter by repository, CI, review, next step, author, label or age; hide drafts or bots")}>${icon("filter")}Filters<span class="count" id="filter-count" hidden></span></button>
          <span class="spacer"></span>
          <label class="select"${tip("Group the list by")}>${icon("layers")}
            <select id="by" aria-label="Group by">
              <option value="repo">Repository</option><option value="group">Group</option><option value="step">Next step</option><option value="none">No grouping</option>
            </select></label>
          <label class="select"${tip("Sort within each section")}>${icon("sort")}
            <select id="sort" aria-label="Sort">
              <option value="attention">Needs attention</option><option value="updated">Recently updated</option>
              <option value="created">Newest</option><option value="number">Number</option><option value="size">Largest</option>
            </select></label>
        </div>
      </div>
      <div class="chips" id="chips"></div>
      <div class="tiles" id="tiles"></div>
      <div id="errors"></div>
      <div id="list"></div>
      <div id="bulk"></div>`;
  },

  update(r: Route) {
    const f = fromQuery(r.query);
    saveFilters(f);
    const e = want(key(f));
    for (const b of document.querySelectorAll<HTMLButtonElement>("#who button, #state button")) {
      const on = (f as any)[b.dataset.k!] === b.dataset.v;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    const search = el<HTMLInputElement>("search");
    if (document.activeElement !== search) search.value = f.q;
    el<HTMLSelectElement>("by").value = f.by;
    el<HTMLSelectElement>("sort").value = f.sort;
    const count = filterCount(f);
    const fc = el("filter-count");
    fc.hidden = !count;
    fc.textContent = String(count);
    el("filter-btn").classList.toggle("on", count > 0);

    const base = applyFilters(e.prs, f);
    const quick = QUICK.find((q) => q.key === f.quick);
    const shown = base.filter((p) => !quick || (p.partial && p.state === "open") || quick.test(p, store.me));
    showing(sections(f, shown).flatMap((s) => s.items.map(refOf)));
    const hiddenCount = e.prs.length - base.length;
    setHtml("prs-sub", e.loaded
      ? `${plural(shown.length, f.state === "open" ? "open pull request" : `${f.state} pull request`)}${f.who === "mine" ? " by you" : ""} in ${plural(new Set(shown.map((p) => p.repo)).size, "repository", "repositories")}${hiddenCount ? ` · <button class="link" data-action="clear-filters">${n(hiddenCount)} hidden by filters</button>` : ""}`
      : "");

    setHtml("chips", activeChips(f)
      .map((c, i) => `<button class="chip removable" data-action="unchip" data-i="${i}"${tip("Remove this filter")}>${icon(c.icon)}${esc(c.label)}${icon("x", "x")}</button>`)
      .join("") + (count ? `<button class="link small" data-action="clear-filters">Clear all</button>` : ""));

    renderTiles(f, base);
    setHtml("errors", e.errors
      .map((x) => `<div class="alert">${icon("conflict")}<div><b>${x.account ? `Couldn't read ${esc(x.repos.join(", "))} as ${esc(x.account)}` : "Couldn't load pull requests"}</b><br>${esc(x.message)}</div></div>`)
      .join(""));
    renderList(f, shown, e.loaded, e.prs.length);
    setHtml("bulk", bulkBar());
    if (panelOpen) renderPanel(f, e.prs);
  },
};

function renderTiles(f: Filters, base: PR[]) {
  // Counts that need details say "…" until every PR's details are in.
  const waiting = base.some((p) => p.partial && p.state === "open");
  const tile = (k: string, label: string, count: number, tone: string, ic: string, helpText: string, exact = true) =>
    `<button class="tile${f.quick === k ? " on" : ""}${count || !exact ? "" : " zero"}" data-action="quick" data-key="${k}" aria-pressed="${f.quick === k}"${tip(`${helpText}\n${f.quick === k ? "Click to show all" : "Click to show only these"}`)}>
       <span class="tile-label"><span class="tone-${tone}">${icon(ic)}</span><span>${esc(label)}</span></span>
       <span class="tile-value">${exact ? n(count) : `${count ? n(count) : ""}…`}</span></button>`;
  setHtml("tiles", tile("", f.state === "open" ? "Open" : f.state === "merged" ? "Merged" : "Closed", base.length, f.state === "merged" ? "merged" : f.state === "closed" ? "neutral" : "good", f.state, "Everything the filters let through") +
    QUICK.filter((q) => f.state === "open" || !q.open)
      .filter((q) => q.key !== "drafts" || !f.hide.includes("drafts"))
      .filter((q) => q.key !== "requested" || f.who === "all")
      .map((q) => tile(q.key, q.label, base.filter((p) => q.test(p, store.me)).length, q.tone, q.icon, q.help, !waiting || q.key === "drafts"))
      .join(""));
}

const SORTS: Record<string, (a: PR, b: PR) => number> = {
  attention: (a, b) => nextStep(a).rank - nextStep(b).rank || b.updatedAt.localeCompare(a.updatedAt),
  updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  created: (a, b) => b.createdAt.localeCompare(a.createdAt),
  number: (a, b) => a.repo.localeCompare(b.repo) || b.number - a.number,
  size: (a, b) => b.additions + b.deletions - (a.additions + a.deletions),
};

function sections(f: Filters, prs: PR[]): { key: string; title: string; iconName: string; href?: string; tone?: string; items: PR[] }[] {
  const sorted = [...prs].sort(SORTS[f.sort] ?? SORTS.attention);
  if (f.by === "none") return [{ key: "all", title: "All", iconName: "stack", items: sorted }];
  if (f.by === "step") {
    const by = Map.groupBy(sorted, (p) => nextStep(p).key);
    return [...by.keys()]
      .sort((a, b) => (STEPS[a]?.rank ?? 9) - (STEPS[b]?.rank ?? 9))
      .map((k) => ({ key: `step:${k}`, title: STEPS[k]?.name ?? k, iconName: STEPS[k]?.icon ?? "dot", tone: STEPS[k]?.tone, items: by.get(k)! }));
  }
  if (f.by === "group") {
    const out = new Map<string, { key: string; title: string; iconName: string; href?: string; items: PR[] }>();
    const loose: PR[] = [];
    for (const p of sorted) {
      const gs = groupsOf(p);
      if (!gs.length) loose.push(p);
      for (const g of gs) {
        const s = out.get(g.id) ?? { key: `group:${g.id}`, title: g.name, iconName: "group", href: `/groups/${encodeURIComponent(g.id)}`, items: [] };
        s.items.push(p);
        out.set(g.id, s);
      }
    }
    const list = [...out.values()].sort((a, b) => a.title.localeCompare(b.title));
    if (loose.length) list.push({ key: "group:", title: "Not in a group", iconName: "inbox", items: loose });
    return list;
  }
  const by = Map.groupBy(sorted, (p) => p.repo);
  return [...by.keys()]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    .map((repo) => ({ key: repo, title: repo, iconName: "repo", href: `https://github.com/${repo}/pulls`, items: by.get(repo)! }));
}

function renderList(f: Filters, prs: PR[], loaded: boolean, total: number) {
  const box = el("list");
  if (!loaded) {
    setHtml(box, `<div class="empty"><span class="spin"></span>Loading pull requests…</div>`);
    return;
  }
  if (!store.tracked.length) {
    setHtml(box, `<div class="empty">${icon("repo", "big")}<h2>No repositories yet</h2><p>Pick the repositories to watch, from any gh account.</p>
      <a class="btn primary" href="/repos?add=1">${icon("plus")}Add repositories</a></div>`);
    return;
  }
  if (!prs.length) {
    setHtml(box, `<div class="empty">${icon("search", "big")}<h2>Nothing here</h2><p>${total ? "No pull requests match these filters." : `No ${f.state} pull requests${f.who === "mine" ? " by you" : ""}.`}</p>
      ${total ? `<button class="btn" data-action="clear-filters">${icon("x")}Clear filters</button>` : ""}</div>`);
    return;
  }
  const stacks = stackIndex(list(key(f)).prs);
  setHtml(box, sections(f, prs)
    .map((s) => {
      const shut = collapsed.has(s.key);
      const external = s.href?.startsWith("http");
      const title = s.href
        ? `<a class="group-name" href="${esc(s.href)}"${external ? ` target="_blank" rel="noreferrer"` : ""}${tip(external ? "Pull requests on GitHub" : "Open the group")}>${icon(s.iconName, s.tone ? `tone-${s.tone}` : "")}<span>${esc(s.title)}</span>${external ? icon("external", "dim small-i") : ""}</a>`
        : `<span class="group-name">${icon(s.iconName, s.tone ? `tone-${s.tone}` : "")}<span>${esc(s.title)}</span></span>`;
      return `<section class="group${shut ? " shut" : ""}">
        <header class="group-head">
          <button class="group-toggle" data-action="collapse" data-key="${esc(s.key)}" aria-expanded="${!shut}"${tip(shut ? "Expand" : "Collapse", true)}>${icon("chevron")}</button>
          ${title}<span class="count">${n(s.items.length)}</span>
        </header>
        ${shut ? "" : `<div class="cols"><span>Pull request</span><span>Review</span><span>CI</span><span>Conversation</span><span>Next step</span><span></span></div>
        ${s.items.map((p) => prRow(p, { everyone: f.who === "all", showRepo: f.by !== "repo", selectable: true, stacks })).join("")}`}
      </section>`;
    })
    .join(""));
}

// --------------------------------------------------------- filter panel --

const panel = document.createElement("div");
panel.className = "popover filter-panel";
panel.setAttribute("role", "dialog");
panel.setAttribute("aria-label", "Filters");
panel.hidden = true;
document.body.append(panel);

function renderPanel(f: Filters, all: PR[]) {
  const scroll = panel.querySelector(".popover-body")?.scrollTop ?? 0;
  const counts = (pick: (p: PR) => string[]) => {
    const m = new Map<string, number>();
    for (const p of all) for (const v of pick(p)) m.set(v, (m.get(v) ?? 0) + 1);
    return m;
  };
  const repoCounts = counts((p) => [p.repo]);
  const repos = [...new Set([...store.tracked.map((t) => t.repo), ...repoCounts.keys(), ...f.repo])].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const authorCounts = counts((p) => [p.author.login]);
  const avatars = new Map(all.map((p) => [p.author.login, p.author.avatar]));
  const authors = [...new Set([...authorCounts.keys(), ...f.author])].sort((a, b) => (authorCounts.get(b) ?? 0) - (authorCounts.get(a) ?? 0));
  const labelCounts = counts((p) => p.labels.map((l) => l.name));
  const colors = new Map(all.flatMap((p) => p.labels.map((l) => [l.name, l.color] as const)));
  const labels = [...new Set([...labelCounts.keys(), ...f.label])].sort();
  const stepCounts = counts((p) => [nextStep(p).key]);

  const has = (k: keyof Filters, v: string) => ((f[k] as string[]) ?? []).some((x) => x.toLowerCase() === v.toLowerCase());
  const check = (k: keyof Filters, v: string, label: string, extra = "", c?: number) =>
    `<label class="opt"><input type="checkbox" data-filter="${k}" value="${esc(v)}" ${has(k, v) ? "checked" : ""}>${extra}<span class="opt-name">${esc(label)}</span>${c !== undefined ? `<span class="muted small">${n(c)}</span>` : ""}</label>`;
  const radio = (k: keyof Filters, options: Record<string, string>) =>
    `<div class="pills">${Object.entries({ "": "Any", ...options })
      .map(([v, label]) => `<label class="pill${(f[k] as string) === v ? " on" : ""}"><input type="radio" name="${k}" data-filter="${k}" value="${esc(v)}" ${(f[k] as string) === v ? "checked" : ""}>${esc(label)}</label>`)
      .join("")}</div>`;
  const section = (title: string, helpText: string, body: string) =>
    `<section><h3>${esc(title)} ${help(helpText)}</h3>${body}</section>`;

  panel.innerHTML = `<header class="popover-head"><h2>${icon("filter")}Filters</h2>
      <button class="link small" data-action="clear-filters">Reset</button>
      <button class="btn ghost icon-only" data-action="filters"${tip("Close (Esc)", true)}>${icon("x")}</button></header>
    <div class="popover-body">
      ${section("Hide", "Hidden pull requests are left out of this list, its tiles and the overview's counts. Groups still show all of theirs.",
        `<div class="opts">${check("hide", "drafts", "Drafts", icon("draft"))}${check("hide", "bots", "Bots (Dependabot, Renovate…)", icon("bot"))}</div>`)}
      ${section("CI", "From the latest run of each check on the latest commit.", radio("ci", CI))}
      ${section("Review", "GitHub's review decision for the pull request.", radio("review", REVIEW))}
      ${section("Updated", "When anything last happened on the pull request: a push, a comment, a review or a label.", radio("age", AGE))}
      ${section("Next step", "What has to happen next, as shown in the Next step column. Pick any number.",
        `<div class="opts cols-2">${Object.entries(STEPS)
          .filter(([k]) => k !== "done" || f.state !== "open")
          .map(([k, s]) => check("step", k, s.name, `<span class="tone-${s.tone}">${icon(s.icon)}</span>`, stepCounts.get(k) ?? 0))
          .join("")}</div>`)}
      ${section("Repositories", "Only these repositories. None ticked means all of them.",
        `<div class="opts scroll">${repos.map((r) => check("repo", r, r, icon("repo", "dim"), repoCounts.get(r) ?? 0)).join("") || `<p class="muted small">None tracked.</p>`}</div>`)}
      ${f.who === "all" || f.author.length ? section("Authors", "Only pull requests opened by these people.",
        `<div class="opts scroll">${authors.map((a) => check("author", a, a, avatar(avatars.get(a) ?? `https://github.com/${a}.png?size=48`, a, "", ""), authorCounts.get(a) ?? 0)).join("") || `<p class="muted small">No authors in this view.</p>`}</div>`) : ""}
      ${section("Labels", "Pull requests with any of these labels.",
        `<div class="opts scroll">${labels.map((l) => check("label", l, l, `<i class="dot" style="background:#${esc(colors.get(l) ?? "888")}"></i>`, labelCounts.get(l) ?? 0)).join("") || `<p class="muted small">No labels in this view.</p>`}</div>`)}
    </div>`;
  panel.querySelector(".popover-body")!.scrollTop = scroll;
}

function placePanel() {
  const b = document.getElementById("filter-btn");
  if (!b) return;
  const r = b.getBoundingClientRect();
  const w = Math.min(420, innerWidth - 16);
  panel.style.width = `${w}px`;
  panel.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  panel.style.top = `${r.bottom + 6}px`;
  panel.style.maxHeight = `${innerHeight - r.bottom - 16}px`;
}

export function closePanel() {
  if (!panelOpen) return;
  panelOpen = false;
  panel.hidden = true;
  document.getElementById("filter-btn")?.setAttribute("aria-expanded", "false");
}
export const panelIsOpen = () => panelOpen;

panel.addEventListener("change", (ev) => {
  const input = ev.target as HTMLInputElement;
  const k = input.dataset.filter as keyof Filters | undefined;
  if (!k) return;
  const f = filters();
  if (input.type === "radio") setFilters({ [k]: input.value } as Partial<Filters>);
  else {
    const now = (f[k] as string[]).filter((x) => x.toLowerCase() !== input.value.toLowerCase());
    setFilters({ [k]: input.checked ? [...now, input.value] : now } as Partial<Filters>);
  }
});
document.addEventListener("pointerdown", (ev) => {
  const t = ev.target as HTMLElement;
  if (panelOpen && !t.closest(".filter-panel") && !t.closest("#filter-btn") && !t.closest(".tip")) closePanel();
});
addEventListener("resize", () => panelOpen && placePanel());

// ---------------------------------------------------------------- actions --

on("set", (t) => {
  rows.selected.clear();
  setFilters({ [t.dataset.k!]: t.dataset.v, quick: "" } as Partial<Filters>);
});
on("quick", (t) => {
  const k = t.dataset.key ?? "";
  setFilters({ quick: k && filters().quick !== k ? k : "" });
});
on("filters", () => {
  if (panelOpen) return closePanel();
  panelOpen = true;
  panel.hidden = false;
  document.getElementById("filter-btn")?.setAttribute("aria-expanded", "true");
  renderPanel(filters(), list(key(filters())).prs);
  placePanel();
  panel.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
});
on("unchip", (t) => {
  const chip = activeChips(filters())[Number(t.dataset.i)];
  if (chip) setFilters(chip.clear);
});
on("clear-filters", () => setFilters({ ...NO_FILTERS, quick: "", q: "" }));
on("collapse", (t) => {
  const k = t.dataset.key!;
  collapsed.has(k) ? collapsed.delete(k) : collapsed.add(k);
  localStorage.setItem("collapsed", JSON.stringify([...collapsed]));
  prsPage.update(current());
});

export function wirePrsInputs() {
  document.addEventListener("input", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.id === "search") setFilters({ q: (t as HTMLInputElement).value }, true);
  });
  document.addEventListener("change", (ev) => {
    const t = ev.target as HTMLSelectElement;
    if (t.id === "by") setFilters({ by: t.value as Filters["by"] });
    if (t.id === "sort") setFilters({ sort: t.value as Filters["sort"] });
  });
}
