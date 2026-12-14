// The dashboard page: the side navigation, the router, and the page for the current
// path. Plain DOM, no framework; each page has a skeleton (mount) and fills it in
// (update) whenever data or the URL changes.
import { anyLoading, lastFetched, list, loadAccounts, loadGroups, onChange, refreshAll, store } from "./data";
import { savedFilters, hiddenBy } from "./filters";
import { actions, api, setHtml, ago, avatar, el, esc, icon, installTooltips, n, tip, when } from "./lib";
import { needsYou } from "./model";
import { groupPage, groupsPage } from "./pages/groups";
import { overviewPage } from "./pages/overview";
import { closePanel, panelIsOpen, prsPage, wirePrsInputs } from "./pages/prs";
import { reposPage } from "./pages/repos";
import { wirePicker } from "./picker";
import { current, go, installRouter, onNavigate, type Page } from "./router";
import { closeMenu, menuKeys, menuOpen, onRowsChange, rows } from "./rows";

const missingPage = {
  title: () => "Not found",
  mount: () => `<div class="empty">${icon("search", "big")}<h2>No page here</h2><p>${esc(location.pathname)} isn't a page of the dashboard.</p><a class="btn" href="/">${icon("home")}Overview</a></div>`,
  update() {},
};
const PAGES: Record<Page, { title: (id: string) => string; mount: () => string; update: (arg: any) => void }> = {
  overview: overviewPage,
  prs: prsPage,
  groups: groupsPage,
  group: groupPage,
  repos: reposPage,
  missing: missingPage,
};

// ---------------------------------------------------------------- the nav --

const narrow = matchMedia("(max-width: 1000px)");
const compact = () => localStorage.getItem("nav") === "compact" || narrow.matches;

function renderNav(page: Page) {
  const app = el("app");
  const small = compact();
  app.classList.toggle("compact", small);
  const mine = store.lists.get("open:mine")?.prs.filter(hiddenBy(savedFilters())) ?? [];
  const you = mine.filter(needsYou).length;
  const groups = store.groups.filter((g) => !g.archived).length;
  const item = (href: string, pages: Page[], iconName: string, label: string, count = "", tipText = label) =>
    `<a class="nav-item${pages.includes(page) ? " on" : ""}" href="${href}"${pages.includes(page) ? ` aria-current="page"` : ""}${small ? tip(`${tipText}${count ? ` (${count.replace(/<[^>]+>/g, "")})` : ""}`) : ""}>
      ${icon(iconName)}<span class="nav-text">${esc(label)}</span>${count}</a>`;
  setHtml("nav-links", item("/", ["overview"], "home", "Overview") +
    item("/prs", ["prs"], "open", "Pull requests", you ? `<span class="nav-count tone-bg-serious">${n(you)}</span>` : "", you ? "Pull requests: need you" : "Pull requests") +
    item("/groups", ["groups", "group"], "group", "Groups", groups ? `<span class="nav-count">${n(groups)}</span>` : "") +
    item("/repos", ["repos"], "repo", "Repositories", store.tracked.length ? `<span class="nav-count">${n(store.tracked.length)}</span>` : ""));

  setHtml("accounts", store.accounts
    .map((a) => `<a class="acct${a.active ? " active" : ""}${a.ok ? "" : " bad"}" href="https://github.com/${esc(a.login)}" target="_blank" rel="noreferrer"${tip(`${a.login}${a.active ? " · gh's active account" : ""}${a.ok ? "" : " · gh can't use this account"}\nscopes: ${a.scopes || "none"}`)}>${avatar(`https://github.com/${a.login}.png?size=48`, a.login, "", "")}<span class="nav-text">${esc(a.login)}</span></a>`)
    .join(""));

  const at = lastFetched();
  const busy = anyLoading();
  const refresh = el("refresh");
  refresh.classList.toggle("busy", busy);
  setHtml("updated", busy ? "Loading…" : at ? `Updated <time datetime="${esc(at)}">${ago(at)}</time>` : "Refresh");
  refresh.dataset.tip = `${busy ? "Loading…" : "Refresh from GitHub (r)"}${at ? `\nLast loaded ${when(at)}` : ""}`;
  refresh.setAttribute("aria-label", "Refresh from GitHub");
  const c = el("compact");
  c.hidden = narrow.matches;
  c.dataset.tip = small ? "Expand the sidebar" : "Collapse the sidebar";
  c.setAttribute("aria-label", c.dataset.tip);
  el("brand").dataset.tip = small ? "PR dashboard: overview" : "";
}

// ----------------------------------------------------------------- render --

let mounted = "";
function render() {
  let r = current();
  const page = PAGES[r.page];
  const key = `${r.page}:${r.id}`;
  if (mounted !== key) {
    closePanel();
    closeMenu();
    if (r.page !== "prs") rows.selected.clear();
    el("page").innerHTML = page.mount();
    mounted = key;
    r = current(); // a page may tidy its URL as it mounts
  }
  page.update(r.page === "group" ? r.id : r);
  renderNav(r.page);
  const mine = store.lists.get("open:mine")?.prs.filter(hiddenBy(savedFilters())) ?? [];
  const you = mine.filter(needsYou).length;
  document.title = `${you ? `(${you}) ` : ""}${page.title(r.id)} · PR dashboard`;
}

onChange(render);
onNavigate(render);
onRowsChange(render);

// ----------------------------------------------------------------- events --

document.addEventListener("click", (ev) => {
  const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-action]");
  if (!t) return;
  const run = actions.get(t.dataset.action!);
  if (run) run(t, ev);
});

actions.set("refresh", () => refreshAll());
actions.set("compact", () => {
  localStorage.setItem("nav", localStorage.getItem("nav") === "compact" ? "" : "compact");
  renderNav(current().page);
});
narrow.addEventListener("change", () => renderNav(current().page));

// Keys: / search, r refresh, g then o/p/g/r to move between pages, Esc closes things.
let chord = 0;
document.addEventListener("keydown", (ev) => {
  if (menuKeys(ev)) return;
  if (ev.key === "Escape" && panelIsOpen()) {
    closePanel();
    document.getElementById("filter-btn")?.focus();
    return;
  }
  const typing = (ev.target as HTMLElement).closest("input, select, textarea") || document.querySelector("dialog[open]");
  if (typing || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (Date.now() - chord < 1200) {
    chord = 0;
    const to = { o: "/", p: "/prs", g: "/groups", r: "/repos" }[ev.key];
    if (to) {
      ev.preventDefault();
      go(to);
    }
    return;
  }
  if (ev.key === "g") chord = Date.now();
  else if (ev.key === "/") {
    ev.preventDefault();
    if (current().page !== "prs") go("/prs");
    document.getElementById("search")?.focus();
  } else if (ev.key === "r") refreshAll();
});

// Keep it current: every two minutes while visible, and on coming back to the tab.
setInterval(() => document.visibilityState === "visible" && refreshAll(), 120_000);
setInterval(() => renderNav(current().page), 30_000);
document.addEventListener("visibilitychange", () => {
  const at = lastFetched();
  if (document.visibilityState === "visible" && (!at || Date.now() - new Date(at).getTime() > 60_000)) refreshAll();
});

// ------------------------------------------------------------------ start --

// Icons in the static markup: <i data-icon="name"></i>.
for (const slot of document.querySelectorAll<HTMLElement>("i[data-icon]")) slot.outerHTML = icon(slot.dataset.icon!);
installTooltips();
installRouter();
wirePicker();
wirePrsInputs();
list("open:mine"); // paint from the browser's snapshot before anything loads
render();
loadAccounts();
loadGroups();
api("/api/health")
  .then((h) => {
    const v = el("version");
    v.textContent = h.version;
    v.dataset.tip = /^v\d+\.\d+\.\d+$/.test(h.version) ? `Release ${h.version}: see all releases (prm update moves to the newest)` : `Running ${h.version}, not a release`;
  })
  .catch(() => {});
