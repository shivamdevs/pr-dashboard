// The dashboard's page: one shell, drawn again whenever the data or the address changes.
//   /              the overview: a few numbers, what to do next, groups, and the week
//   /prs           the table: views, filters, sorting, selecting several, bulk actions
//   /groups        the groups, and /groups/<id> one group's merge line
//   /repos         the tracked repositories
// A PR opens beside whichever list it was picked from (?pr=owner/repo#1).
import {
  createGroup, deleteGroup, lastFetched, list, loadAccounts, loadGroups, loadList, loadRefs, onChange, patchGroup, patchNeeds, refreshAll, showing, store, want, type ListKey,
} from "./data";
import { ago, age, plural } from "./format";
import { actions, api, confirmAction, copy, esc, hideStaleTip, hideTip, icon, installTooltips, toast as notify } from "./lib";
import {
  ciView, dependencies, dependents, groupStats, isBot, mergeOrder, neededBy, needsYou, nextStep, refOf, reviewView, sameRef, shortRef, suggestGroups, WAITING,
  type Group, type PR,
} from "./model";
import { openPicker, wirePicker } from "./picker";

type Running = { repo: string; branch: string; kind: string; name: string; state: string; url: string; behind: number };
const $ = <T extends HTMLElement>(q: string) => document.querySelector(q) as T;
const $$ = (q: string) => [...document.querySelectorAll<HTMLElement>(q)];
const saved = (k: string, d: string) => localStorage.getItem(`ui:${k}`) ?? d;
const S = {
  running: [] as Running[], version: "", cursor: "", anchor: "", sort: "attention", dir: 1, picked: new Set<string>(), menu: "", archived: false, drag: "",
  drafts: saved("drafts", "1") === "1", bots: saved("bots", "0") === "1", dismissed: new Set<string>(JSON.parse(localStorage.getItem("dismissed-suggestions") ?? "[]") as string[]),
};

// ------------------------------------------------------------------- data --

// Every PR the page knows, by reference: the latest copy from any list or lookup.
// Worked out once per drawing; everything below reads it.
let known = new Map<string, PR>();
let askedRefs = new Set<string>();
let me = new Set<string>();
function index() {
  known = new Map();
  // Lookups first, then the lists, which are refreshed more often: on the same updatedAt
  // (resolving a thread doesn't move it) the list's copy wins, unless it lacks the details.
  const put = (p: PR) => {
    const k = refOf(p).toLowerCase(), had = known.get(k);
    if (!had || p.updatedAt > had.updatedAt || (p.updatedAt === had.updatedAt && (!p.partial || had.partial))) known.set(k, p);
  };
  store.refs.forEach(put);
  for (const e of store.lists.values()) e.prs.forEach(put);
  me = new Set(store.me.map((x) => x.toLowerCase()));
  askedRefs = new Set(everyone().filter((p) => !isMine(p) && p.review.requested.some((r) => me.has(r.name.toLowerCase()))).map((p) => refOf(p).toLowerCase()));
}
const find = (ref: string) => known.get(ref.toLowerCase());
const live = (p: PR) => find(refOf(p)) ?? p;
const isMine = (p: PR) => me.has(p.author.login.toLowerCase());
const shown = (p: PR) => (S.drafts || !p.draft) && (S.bots || !isBot(p));
const own = () => list("open:mine").prs.map(live).filter((p) => p.state === "open" && shown(p));
const everyone = () => list("open:all").prs.map(live).filter((p) => p.state === "open" && shown(p));
// Someone else's PR that asks one of your accounts for a review.
const asked = () => everyone().filter((p) => askedRefs.has(refOf(p).toLowerCase()) && !p.draft);
const active = () => store.groups.filter((g) => !g.archived);
const groupsOf = (p: PR) => active().filter((g) => g.prs.some((r) => sameRef(r, refOf(p))));
const groupById = (id: string) => store.groups.find((g) => g.id === id);
const stats = (g: Group) => groupStats(g, find, store.refsLoading > 0);
const unblocks = (p: PR) => [...dependents(refOf(p))].filter((r) => find(r)?.state === "open").length;
// "MDM · Device enrollment": the short name is the part after a short prefix.
const short = (g: Group) => { const [x, ...rest] = g.name.split(" · "); return x.length < 4 && rest.length ? rest.join(" · ") : x; };
const about = (g: Group) => (g.name.startsWith(short(g)) ? g.name.slice(short(g).length).replace(/^ · /, "") : "");
const isCustom = (g: Group) => g.sort === "custom";
const inOrder = (g: Group) => { const s = stats(g).prs; return isCustom(g) ? s : [...s.filter((p) => p.state !== "open"), ...mergeOrder(s.filter((p) => p.state === "open"))]; };
const urls = (refs: string[]) => refs.map((r) => `- https://github.com/${r.replace("#", "/pull/")}`).join("\n");

// What the header says: what's loading right now, else what failed, else when it last updated.
const WHAT: Record<string, string> = { "open:mine": "your pull requests", "open:all": "everyone's pull requests", "merged:mine": "what you merged", "merged:all": "merged pull requests", "closed:mine": "your closed pull requests", "closed:all": "closed pull requests" };
function jobs() {
  const out: string[] = [];
  for (const [k, e] of store.lists) if (e.loading) out.push(`${e.fetchedAt ? "Updating" : "Loading"} ${WHAT[k] ?? k}`);
  if (store.refsLoading) out.push("Checking CI and reviews");
  if (!store.groupsLoaded) out.push("Loading groups");
  return out;
}
// The server can't be reached at all: the list of your PRs failed with no account named.
const down = () => { const e = list("open:mine"); return e.errors.some((x) => !x.account) && !e.prs.length ? e.errors[0].message : ""; };
const failures = () => [...store.lists.values()].flatMap((e) => e.errors.filter((x) => x.account));
function statusFace() {
  const j = jobs(), bad = failures(), repos = new Set(bad.flatMap((x) => x.repos)), at = lastFetched();
  if (down()) return { cls: "bad", i: icon("conflict"), t: "Can't reach the dashboard", tip: `${down()}\nClick to try again` };
  if (j.length) return { cls: "on", i: "<i class='spin'></i>", t: j[0], tip: j.join("\n") };
  if (bad.length) return { cls: "bad", i: icon("conflict"), t: repos.size ? `${plural(repos.size, "repository", "repositories")} didn't load` : "Something didn't load", tip: `${[...new Set(bad.map((x) => x.message))].join("\n")}\nClick to try again` };
  return { cls: "", i: icon("refresh"), t: at ? `Updated ${ago(at)}` : "Update", tip: "Update now  r" };
}
function status() {
  const el = $("#status");
  if (!el) return;
  const f = statusFace();
  el.className = `status ${f.cls}`;
  el.dataset.tip = f.tip;
  el.setAttribute("aria-label", f.t);
  el.innerHTML = `${f.i}<span class="lbl">${esc(f.t)}</span>`;
}

// ------------------------------------------------------------------ state --

// Every check that ended badly was cancelled: nothing in the code failed.
const cancelled = (p: PR) => ciView(p).label === "Failing" && !p.ci.counts.fail && p.ci.counts.cancelled > 0;
const WORDS: Record<string, string> = { conflicts: "Fix conflicts", ready: "Merge it", review: "Wait for review", draft: "Finish the draft" };
const step = (p: PR) => {
  const s = nextStep(p);
  if (p.state === "open" && askedRefs.has(refOf(p).toLowerCase())) return { ...s, key: "asked", tone: "serious", icon: "eye", label: "Review it", rank: 1 };
  if (s.key === "ci" && cancelled(p)) return { ...s, tone: "warning", icon: "refresh", label: "Re-run cancelled checks" };
  return { ...s, label: s.label === "Auto-merge on" ? s.label : (WORDS[s.key] ?? s.label).replace(/^Merge [\w.-]+#/, "Merge #") };
};
const yours = (p: PR) => p.state === "open" && (isMine(p) ? needsYou(p) : step(p).key === "asked");
const DO: Record<string, [string, string]> = {
  conflicts: ["Fix conflicts", "/conflicts"], ci: ["See checks", "/checks"], changes: ["See the review", "/files"], threads: ["Answer threads", "/files"],
  ready: ["Merge", ""], request: ["Ask for a review", ""], behind: ["Update branch", ""], running: ["See checks", "/checks"], asked: ["Review", "/files"], blocked: ["See why", ""],
};
const byNeed = (a: PR, b: PR) => step(a).rank - step(b).rank || unblocks(b) - unblocks(a) || b.updatedAt.localeCompare(a.updatedAt);
const byImpact = (a: PR, b: PR) => unblocks(b) - unblocks(a) || byNeed(a, b);
const ci = (p: PR) => {
  const v = ciView(p), c = p.ci.counts;
  if (v.label === "Passing" && !c.pass) return { ...v, tone: "neutral", icon: "minus", label: "No checks ran" };
  if (cancelled(p)) return { ...v, tone: "warning", icon: "cancel", label: "Cancelled" };
  return v;
};
const ciText = (p: PR) => {
  const c = p.ci.counts;
  return [c.fail && `${c.fail} failed`, c.pending && `${c.pending} running`, c.pass && `${c.pass} passed`, c.cancelled && `${c.cancelled} cancelled`, c.skip && `${c.skip} skipped`].filter(Boolean).join(", ") || "No checks";
};

// ---------------------------------------------------------------- routing --

const route = () => {
  const [page = "", ...rest] = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  return { page, id: rest.join("/"), q: new URLSearchParams(location.search) };
};
const q = (k: string) => route().q.get(k) ?? "";
// This page's address with some of its query changed; an empty value drops the key.
const here = (patch: Record<string, string>, path = location.pathname) => {
  const s = new URLSearchParams(path === location.pathname ? location.search : "");
  for (const [k, v] of Object.entries(patch)) v ? s.set(k, v) : s.delete(k);
  return path + (s.size ? `?${s}` : "");
};
// A group's page, or a PR open beside it. Without a PR it's the bare page: here() would
// keep the current ?pr= when already on that group.
const groupUrl = (g: Group, pr?: PR) => (pr ? here({ pr: refOf(pr) }, `/groups/${encodeURIComponent(g.id)}`) : `/groups/${encodeURIComponent(g.id)}`);
const prUrl = (p: PR) => {
  const r = route();
  if (r.page === "prs" || (r.page === "groups" && r.id)) return here({ pr: refOf(p) });
  const g = groupsOf(p)[0];
  return g ? groupUrl(g, p) : here({ pr: refOf(p) }, "/prs");
};
const go = (to: string, replace = false) => { history[replace ? "replaceState" : "pushState"](null, "", to); S.menu = ""; render(); };

// ----------------------------------------------------------------- pieces --

const tip = (t: string, label = true) => ` data-tip="${esc(t)}"${label ? ` aria-label="${esc(t.split("\n")[0])}"` : ""}`;
const help = (t: string) => `<button type="button" class="help" data-help${tip(t)}>${icon("help")}</button>`;
const a = (href: string, body: string, cls = "", more = "") => `<a href="${esc(href)}" class="${cls}"${more}>${body}</a>`;
const out = (href: string, body: string, cls = "", more = "") => a(href, body, cls, ` target="_blank" rel="noreferrer"${more}`);
const title = (p: PR) => esc(p.title.replace(/\s*\(v[\d.]+\)$/, ""));
const chip = (p: PR) => { const s = step(p); return `<span class="step ${s.tone}"${tip(nextStep(p).key === "after" ? nextStep(p).label : s.label, false)}>${icon(s.icon)}<span>${esc(s.label)}</span></span>`; };
const who = (src: string | null, login: string, t = login, tone = "") => `<span class="ava ${tone}"${tip(t)}>${esc(login[0]?.toUpperCase() ?? "")}${src ? `<img src="${esc(src)}" alt="" loading="lazy" />` : ""}</span>`;
const people = (p: PR) => {
  const m = new Map<string, string>();
  for (const r of p.review.reviews) m.set(r.login, who(r.avatar, r.login, `${r.login}: ${r.state.toLowerCase().replaceAll("_", " ")}`, r.state === "APPROVED" ? "good" : r.state === "CHANGES_REQUESTED" ? "critical" : ""));
  for (const r of p.review.requested) if (!m.has(r.name)) m.set(r.name, who(r.avatar, r.name, `${r.name}: asked`));
  return `<span class="avas">${[...m.values()].slice(0, 3).join("")}</span>`;
};
const mark = (v: { tone: string; icon: string; label: string }, t = v.label) => `<span class="mark ${v.tone}"${tip(t)}>${icon(v.icon)}</span>`;
const frees = (p: PR) => { const n = unblocks(p); return n ? `<span class="frees"${tip(`${plural(n, "PR")} can't merge until this one does`)}>${icon("layers")}${n}</span>` : ""; };
const act = (p: PR) => { const s = step(p), [label, path] = DO[s.key] ?? ["Open", ""]; return out(p.url + path, `${esc(label)}${icon("external")}`, `btn ${yours(p) ? "primary" : ""}`, tip("Opens on GitHub", false)); };
const bar = (g: Group) => { const s = stats(g), meant = g.prs.length - s.closed; return `<span class="bar"${tip(`${s.merged} of ${meant} merged`)}><i style="width:${s.progress * 100}%"></i></span><span class="num">${s.merged}/${meant}</span>`; };
const ref = (p: PR) => `<span class="ref">${esc(p.repo.split("/")[1])}#${p.number}</span>`;
const size = (p: PR) => `<span class="num add">+${p.additions.toLocaleString()}</span> <span class="num del">−${p.deletions.toLocaleString()}</span>`;
const menu = (key: string, face: string, body: string, cls = "btn", more = "") => `<div class="multi"><button class="${cls}" data-do="menu" data-text="${key}" aria-haspopup="true" aria-expanded="${S.menu === key}"${more}>${face}</button>${S.menu === key ? `<div class="menu" role="menu">${body}</div>` : ""}</div>`;
const check = (on: boolean, label: string, attrs: string, lead = "", n = "") => `<button role="menuitemcheckbox" aria-checked="${on}" ${attrs}><span class="box">${on ? icon("check") : ""}</span>${lead}<span class="t">${esc(label)}</span>${n ? `<span class="num">${n}</span>` : ""}</button>`;
const empty = (i: string, t: string, body = "") => `<div class="empty">${icon(i)}<b>${t}</b>${body ? `<span>${body}</span>` : ""}</div>`;
const skeleton = (n = 9) => `<div class="skels" aria-label="Loading">${"<div class='skel'><i></i><b></b><i></i></div>".repeat(n)}</div>`;
// What stands in for a page that can't show yet.
const blocked = () => {
  if (down()) return empty("conflict", "Can't reach the dashboard", `${esc(down())}<br><button class="btn primary" data-do="refresh">Try again</button>`);
  if (!list("open:mine").loaded) return skeleton();
  if (!store.tracked.length) return empty("repo", "Track a repository to start", `Pick repositories from any gh account; their pull requests show up here.<br><button class="btn primary" data-do="addrepos">${icon("plus")}Add repositories</button>`);
  return "";
};
const alerts = () => [...new Set(failures().map((x) => `<div class="alert">${icon("conflict")}<span><b>Couldn't read ${esc(x.repos.join(", ") || "some repositories")}${x.account ? ` as ${esc(x.account)}` : ""}.</b> ${esc(x.message)}</span><button class="btn" data-do="refresh">Try again</button></div>`))].join("");

// ---------------------------------------------------------------- a group --

const joined = (prs: PR[], i: number) => i > 0 && dependencies(prs[i]).some((d) => sameRef(d.ref, refOf(prs[i - 1])));
const nextRef = (prs: PR[]) => prs.find((p) => p.state === "open" && !dependencies(p).some((d) => d.pr?.state === "open"));
// What a PR needs besides the one drawn right above it.
const also = (prs: PR[], i: number) => dependencies(prs[i]).filter((d) => d.pr?.state === "open" && !(joined(prs, i) && sameRef(d.ref, refOf(prs[i - 1]))));
const node = (p: PR) => `<span class="node ${p.state === "merged" ? "merged" : p.state === "closed" ? "neutral" : step(p).tone}">${icon(p.state === "open" ? step(p).icon : p.state)}</span>`;
const dropBtn = (g: Group, refs: string) => `<button class="icon-btn drop" data-do="drop" data-id="${esc(g.id)}" data-text="${esc(refs)}"${tip("Remove from this group  ⌫")}>${icon("x")}</button>`;

const line = (g: Group) => {
  const prs = inOrder(g), first = nextRef(prs), mine = prs.filter(yours).sort(byImpact)[0], missing = stats(g).missing;
  return `<ol class="line">${prs.map((p, i) => `<li class="${joined(prs, i) ? "linked" : ""} ${p.state} ${S.drag === refOf(p) ? "drag" : ""}" data-ref="${esc(refOf(p))}">
    ${node(p)}${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}
    ${also(prs, i).length ? `<span class="after"${tip(`Merges after ${also(prs, i).map((d) => shortRef(d.ref, p.repo)).join(", ")}`)}>${icon("needs")}${esc(shortRef(also(prs, i)[0].ref, p.repo))}</span>` : ""}
    ${p === first && p !== mine ? `<span class="next">Next</span>` : ""}${ref(p)}${p === mine ? `<span class="step">${act(p)}</span>` : chip(p)}
    ${dropBtn(g, refOf(p))}
    <button class="icon-btn grip" data-do="grip" data-text="${esc(refOf(p))}"${tip("Drag to reorder, or press ↑ ↓")}>${icon("grip")}</button></li>`).join("")}${missing.map((r) => { const why = store.missing.get(r.toLowerCase()); return `<li class="gone"><span class="node neutral">${icon(why ? "conflict" : "clock")}</span><span class="name"><span class="t">${esc(r)}</span></span><span class="ref"${why ? tip(why, false) : ""}>${why ? "Couldn't load" : "Loading…"}</span>${dropBtn(g, r)}<span class="icon-btn"></span></li>`; }).join("")}</ol>`;
};
const orderSeg = (g: Group) => `<div class="seg" role="group" aria-label="Order">${[["merge", "Merge order"], ["custom", "Custom"]].map(([k, l]) => `<button data-do="order" data-id="${esc(g.id)}" data-text="${k}" class="${(isCustom(g) ? "custom" : "merge") === k ? "on" : ""}" aria-pressed="${(isCustom(g) ? "custom" : "merge") === k}">${l}</button>`).join("")}</div>`;
const groupTools = (g: Group) => `<button class="btn" data-do="copy" data-text="${esc(urls([...inOrder(g).map(refOf), ...stats(g).missing]))}">${icon("link")}Copy URLs</button><button class="btn" data-do="add" data-id="${esc(g.id)}">${icon("plus")}Add PR</button>
  ${menu("group", icon("more"), `<button role="menuitem" data-do="rename" data-id="${esc(g.id)}">${icon("edit")}Rename</button><button role="menuitem" data-do="describe" data-id="${esc(g.id)}">${icon("edit")}${g.description ? "Edit the" : "Add a"} description</button><button role="menuitem" data-do="archive" data-id="${esc(g.id)}">${icon(g.archived ? "unarchive" : "archive")}${g.archived ? "Restore" : "Archive"}</button><hr><button role="menuitem" class="danger" data-do="delgroup" data-id="${esc(g.id)}">${icon("trash")}Delete group</button>`, "icon-btn", tip("More"))}`;

function groupPage(g: Group) {
  return `<div class="wide">${a("/groups", `${icon("back")}Groups`, "quiet back")}
    <header class="page-head"><div><h1>${esc(short(g))}${g.archived ? ` <span class="sub">Archived</span>` : ""}</h1>${about(g) ? `<p>${esc(about(g))}</p>` : ""}</div><div class="tools">${g.prs.length ? bar(g) : ""}${groupTools(g)}</div></header>
    <div class="bar-row">${orderSeg(g)}${help("Merge order puts what others depend on first. Custom keeps the order you drag.")}</div>${g.prs.length ? line(g) : empty("group", "No pull requests yet", `<button class="btn primary" data-do="add" data-id="${esc(g.id)}">${icon("plus")}Add PR</button>`)}
    ${g.description ? `<details class="about"><summary>${icon("chevron")}About this group</summary><p>${esc(g.description)}</p></details>` : ""}</div>`;
}

// ------------------------------------------------------- list and PR beside --

function row(p: PR, sel: boolean, cls = "") {
  const s = step(p), label = p.state === "open" ? s.label : p.state === "merged" ? "Merged" : "Closed", tone = p.state === "open" ? s.tone : p.state === "merged" ? "merged" : "neutral";
  return a(prUrl(p), `${node(p)}<span class="two"><span class="t">${title(p)}</span><span class="under"><b class="tone ${tone}">${esc(label)}</b>${ref(p)}</span></span>${frees(p)}<span class="num when">${age(p.updatedAt)}</span>`, `item ${cls} ${p.state} ${sel ? "on" : ""}`, ` data-ref="${esc(refOf(p))}"${sel ? ' aria-current="true"' : ""}`);
}
const rel = (p: PR, d: PR, drop = false) => `<li>${node(d)}${a(prUrl(d), `<span class="t">${title(d)}</span>`, "name")}${ref(d)}${chip(d)}${drop ? `<button class="icon-btn" data-do="unlink" data-id="${esc(refOf(p))}" data-text="${esc(refOf(d))}"${tip("Remove this dependency")}>${icon("x")}</button>` : `<span class="icon-btn"></span>`}</li>`;

function detail(p: PR) {
  const s = step(p), c = ci(p), rv = reviewView(p), deps = dependencies(p), after = neededBy(p).map(find).filter((x): x is PR => !!x);
  const bad = p.ci.checks.filter((x) => ["fail", "pending", "cancelled"].includes(x.status)), run = S.running.filter((x) => x.repo && sameRef(x.repo, p.headRepo ?? p.repo) && x.branch === p.head);
  const wait = deps.filter((d) => d.pr?.state === "open"), n = unblocks(p), open = p.state === "open";
  const why = !open ? `${p.state === "merged" ? "Merged" : "Closed"} ${ago(p.mergedAt ?? p.updatedAt)}.`
    : s.key === "after" ? `Ready once ${wait.map((d) => shortRef(d.ref, p.repo)).join(" and ")} is in.` : s.key === "ready" ? `Approved and passing.${n ? ` ${plural(n, "PR")} ${n === 1 ? "is" : "are"} waiting on this.` : ""}`
    : s.key === "conflicts" ? `Clashes with ${p.base}.` : s.key === "request" ? "Needs a review and nobody has been asked." : s.key === "ci" || s.key === "running" ? ciText(p)
    : s.key === "threads" ? "Reviewers are waiting for an answer." : s.key === "asked" ? `${p.author.login} asked for your review.` : "";
  return `<article class="detail">
    <header><div class="crumb">${out(p.url, `${ref(p)}${icon("external")}`, "quiet", tip("Open on GitHub  o", false))}${groupsOf(p).map((g) => a(groupUrl(g, p), `${icon("group")}<span class="t">${esc(short(g))}</span>`, "quiet") + `<button class="icon-btn in" data-do="drop" data-id="${esc(g.id)}" data-text="${esc(refOf(p))}"${tip(`Remove from ${short(g)}`)}>${icon("x")}</button>`).join("")}<span class="spacer"></span>
      <button class="icon-btn" data-do="copy" data-text="${esc(p.url)}"${tip("Copy link  c")}>${icon("link")}</button><button class="icon-btn" data-do="togroup" data-id="${esc(refOf(p))}"${tip("Add to a group  g")}>${icon("group")}</button>${a(here({ pr: "" }), icon("x"), "icon-btn", tip("Close  Esc"))}</div>
      <h1>${title(p)}</h1><div class="meta">${isMine(p) ? "" : `<span>${esc(p.author.login)}</span>`}${size(p)}<span>${plural(p.files, "file")}</span><span>updated ${ago(p.updatedAt)}</span></div></header>
    <section class="do">${node(p)}<div><b>${esc(open ? s.label : p.state === "merged" ? "Merged" : "Closed")}</b><span>${esc(why)}</span></div>${open ? act(p) : out(p.url, `Open${icon("external")}`, "btn")}</section>
    ${p.partial ? `<p class="sub"><i class="spin"></i> Loading reviews and checks…</p>` : ""}
    <section class="facts">
      ${out(`${p.url}/files`, `${mark(rv)}<b>${rv.label}</b><span class="sub">${people(p)}</span>`)}
      ${out(`${p.url}/checks`, `${mark(c)}<b>${c.label}</b><span class="sub">${ciText(p)}</span>`)}
      ${out(p.url, `${mark({ tone: p.threads.unresolved ? "serious" : "neutral", icon: "thread", label: "Threads" })}<b>${p.threads.unresolved ? `${plural(p.threads.unresolved, "open thread")}` : "No open threads"}</b><span class="sub">${plural(p.comments, "comment")}</span>`)}
      ${out(`${p.url}/commits`, `${mark({ tone: "neutral", icon: "branch", label: "Branch" })}<b class="mono">${esc(p.head)}</b><span class="sub mono">into ${esc(p.base)}</span>`)}
    </section>
    ${bad.length ? `<section><h2>Checks</h2><ul class="rows">${bad.map((x) => `<li>${mark({ tone: x.status === "fail" ? "critical" : "warning", icon: x.status === "fail" ? "x" : x.status === "pending" ? "clock" : "cancel", label: x.status })}${out(x.url ?? p.url, `<span class="t">${esc(x.name)}</span>`, "name")}<span class="ref">${x.status === "fail" ? "failed" : x.status === "pending" ? "running" : "cancelled"}</span></li>`).join("")}</ul></section>` : ""}
    <section><h2>Depends on ${help("This PR waits until these merge. Stacked branches are found by themselves.")}<span class="spacer"></span><button class="btn small" data-do="depend" data-id="${esc(refOf(p))}">${icon("plus")}Add</button></h2>
      ${deps.length ? `<ul class="rows">${deps.map((d) => (d.pr ? rel(p, d.pr, !d.stacked) : `<li><span class="node neutral">${icon("clock")}</span><span class="name"><span class="t">${esc(d.ref)}</span></span>${d.stacked ? "" : `<button class="icon-btn" data-do="unlink" data-id="${esc(refOf(p))}" data-text="${esc(d.ref)}"${tip("Remove this dependency")}>${icon("x")}</button>`}</li>`)).join("")}</ul>` : `<p class="sub">Nothing. It can merge on its own.</p>`}</section>
    ${after.length ? `<section><h2>Needed by</h2><ul class="rows">${after.map((x) => rel(p, x)).join("")}</ul></section>` : ""}
    ${run.length ? `<section><h2>Running on this Mac ${help("alm previews and servers whose folder is on this branch.")}</h2><ul class="rows">${run.map((x) => { const up = x.state === "running"; return `<li>${mark({ tone: up ? "good" : "neutral", icon: up ? "dot" : "minus", label: x.state })}${up && x.url ? out(x.url, `<span class="t">${esc(x.name)}</span>`, "name") : `<span class="name"><span class="t">${esc(x.name)}</span></span>`}<span class="ref">${esc(x.kind)}, ${esc(x.state)}${x.behind ? `, ${plural(x.behind, "commit")} behind` : ""}</span></li>`; }).join("")}</ul></section>` : ""}
  </article>`;
}
const beside = (head: string, prs: PR[], sel: PR, chain = false) => `<div class="split"><div class="pane"><div class="pane-head">${head}</div><div class="${chain ? "chain" : ""}">${prs.map((p, i) => row(p, p === sel, chain && joined(prs, i) ? "linked" : "")).join("")}</div></div><div class="right">${detail(sel)}</div></div>`;

// ------------------------------------------------------------------ table --

const VIEWS: [string, string, (p: PR) => boolean][] = [
  ["", "All", () => true], ["you", "Needs you", yours], ["ready", "Ready", (p) => p.state === "open" && step(p).key === "ready"], ["waiting", "Waiting", (p) => p.state === "open" && WAITING.includes(step(p).key)], ["drafts", "Drafts", (p) => p.draft],
];
const COLS: [string, string, (x: PR, y: PR) => number][] = [
  ["title", "Pull request", (x, y) => x.title.localeCompare(y.title)], ["attention", "Next step", byNeed], ["review", "Review", (x, y) => reviewView(x).label.localeCompare(reviewView(y).label)],
  ["ci", "CI", (x, y) => ci(x).label.localeCompare(ci(y).label)], ["group", "Group", (x, y) => (groupsOf(x)[0]?.name ?? "~").localeCompare(groupsOf(y)[0]?.name ?? "~")], ["size", "Size", (x, y) => y.additions + y.deletions - x.additions - x.deletions], ["updated", "Updated", (x, y) => y.updatedAt.localeCompare(x.updatedAt)],
];
const picked = (k: string) => q(k).split(",").filter(Boolean);
const FILTERS: [string, string, (p: PR) => string[]][] = [["repo", "Repository", (p) => [p.repo]], ["in", "Group", (p) => groupsOf(p).map((g) => g.id)], ["by", "Author", (p) => [p.author.login]]];
const picks = (key: string, label: string, f: (p: PR) => string[], base: PR[]) => {
  const on = picked(key), n = new Map<string, number>(), pic = new Map(base.map((p) => [p.author.login, p.author.avatar]));
  base.forEach((p) => f(p).forEach((k) => n.set(k, (n.get(k) ?? 0) + 1)));
  on.forEach((k) => n.has(k) || n.set(k, 0));
  const name = (k: string) => (key === "repo" ? k.split("/")[1] : key === "in" ? (groupById(k) ? short(groupById(k)!) : k) : k);
  const lead = (k: string) => (key === "by" ? who(pic.get(k) ?? null, k) : icon(key === "repo" ? "repo" : "group"));
  return menu(key, `${label}${on.length ? `<span class="num">${on.length}</span>` : ""}${icon("down")}`, `${[...n].sort((x, y) => y[1] - x[1]).map(([k, c]) => check(on.includes(k), name(k), `data-do="filter" data-key="${key}" data-text="${esc(k)}"`, lead(k), String(c))).join("") || `<p class="sub">Nothing to filter</p>`}${on.length ? `<hr><button data-do="clear" data-key="${key}">${icon("x")}Clear</button>` : ""}`, `btn ${on.length ? "set" : ""}`);
};
const listState = () => (q("state") === "merged" || q("state") === "closed" ? q("state") : "open") as "open" | "merged" | "closed";
const whose = () => (q("who") === "all" ? "all" : "mine");
const listKey = () => `${listState()}:${whose()}` as ListKey;
const base = (): PR[] => {
  if (listState() === "open") return whose() === "all" ? everyone() : [...own(), ...asked()];
  return want(listKey()).prs.map(live).filter(shown);
};
// The list with its filters and search, before the view (All, Needs you…) picks from it.
const filtered = () => {
  const text = q("q").toLowerCase();
  return base().filter((p) => FILTERS.every(([k, , f]) => !picked(k).length || f(p).some((x) => picked(k).includes(x))) && (!text || `${p.title} ${refOf(p)} ${p.head} ${p.author.login}`.toLowerCase().includes(text)));
};
const rows = (from = filtered()) => {
  const v = VIEWS.find((x) => x[0] === q("view")) ?? VIEWS[0], cmp = COLS.find((c) => c[0] === S.sort)![2];
  return from.filter(v[2]).sort((x, y) => S.dir * cmp(x, y));
};
function table(prs: PR[]) {
  const on = prs.length > 0 && prs.every((p) => S.picked.has(refOf(p)));
  if (!list(listKey()).loaded) return skeleton();
  if (!prs.length) return empty("check", "Nothing here", picked("repo").length + picked("in").length + picked("by").length || q("q") ? `<button class="btn" data-do="clearall">Clear filters</button>` : "");
  return `<table role="grid" aria-multiselectable="true"><thead><tr><th class="ck"><input type="checkbox" data-do="pickall" aria-label="Select all" ${on ? "checked" : ""}></th>${COLS.map(([k, l]) => `<th class="c-${k}" aria-sort="${S.sort === k ? (S.dir > 0 ? "ascending" : "descending") : "none"}"><button data-do="sort" data-text="${k}">${l}${S.sort === k ? icon("down", S.dir > 0 ? "" : "flip") : ""}</button></th>`).join("")}</tr></thead><tbody>${prs.map((p) => {
    const g = groupsOf(p)[0], c = ci(p), rv = reviewView(p), k = esc(refOf(p)), n = p.ci.counts, sel = S.picked.has(refOf(p));
    return `<tr data-ref="${k}" tabindex="${(S.cursor ? S.cursor === refOf(p) : p === prs[0]) ? 0 : -1}" aria-selected="${sel}" class="${sel ? "on" : ""}"><td class="ck"><input type="checkbox" data-do="pick" data-text="${k}" aria-label="Select ${k}" ${sel ? "checked" : ""}></td>
      <td class="c-title"><div>${isMine(p) ? "" : who(p.author.avatar, p.author.login)}${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}${ref(p)}</div></td><td class="c-attention"><div>${p.state === "open" ? chip(p) + frees(p) : `<span class="step ${p.state === "merged" ? "merged" : "neutral"}">${icon(p.state)}<span>${p.state === "merged" ? `Merged ${age(p.mergedAt)}` : "Closed"}</span></span>`}</div></td><td class="c-review"><div>${mark(rv)}${people(p)}</div></td><td class="c-ci"><div>${mark(c, `${c.label}: ${ciText(p)}`)}${p.ci.total ? `<span class="num">${p.ci.total - n.skip}/${p.ci.total}</span>` : ""}</div></td>
      <td class="c-group">${g ? a(groupUrl(g), `<span class="t">${esc(short(g))}</span>`, "quiet") : ""}</td><td class="c-size">${size(p)}</td><td class="num c-updated">${age(p.updatedAt)}</td></tr>`;
  }).join("")}</tbody></table>`;
}
const seg = (k: string, opts: [string, string][]) => `<div class="seg">${opts.map(([v, l]) => a(here({ [k]: v }), l, q(k) === v ? "on" : "")).join("")}</div>`;
function prsPage(sel?: PR) {
  const all = filtered(), prs = rows(all), v = q("view"), named = VIEWS.find((x) => x[0] === v)?.[1] ?? "All";
  if (sel) return beside(`<h1>${named === "All" ? "Pull requests" : named}</h1><span class="num">${prs.length}</span><span class="spacer"></span>${a(here({ pr: "" }), `${icon("back")}Table`, "btn small", tip("Back to the table  Esc", false))}`, prs.some((p) => p === sel) ? prs : [sel, ...prs], sel);
  return `<div class="wide"><div class="bar-row"><div class="tabs">${VIEWS.map(([k, l, f]) => a(here({ view: k }), `${l}<span class="num">${all.filter(f).length}</span>`, k === v ? "on" : "")).join("")}</div></div>
    <div class="bar-row">${seg("who", [["", "Mine"], ["all", "Everyone"]])}${seg("state", [["", "Open"], ["merged", "Merged"], ["closed", "Closed"]])}${FILTERS.filter(([k]) => k !== "by" || whose() === "all").map(([k, l, f]) => picks(k, l, f, base())).join("")}<span class="spacer"></span><label class="search">${icon("search")}<input id="q" type="search" placeholder="Filter" value="${esc(q("q"))}" aria-label="Filter pull requests"><kbd>/</kbd></label><button class="icon-btn" data-do="keys"${tip("↑ ↓  move\nSpace  select\nShift ↑ ↓  select more\n↵  open\n?  all shortcuts")}>${icon("terminal")}</button></div>${table(prs)}</div>`;
}

// ------------------------------------------------------------------ overview --

const todoList = () => [...own().filter(needsYou), ...asked()].sort(byImpact);
const waitList = () => own().filter((p) => WAITING.includes(step(p).key));
const merged = () => list("merged:mine").prs.map(live);
const recent = (days: number) => merged().filter((p) => p.mergedAt && Date.now() - +new Date(p.mergedAt) < days * 864e5).sort((x, y) => y.mergedAt!.localeCompare(x.mergedAt!));
// What a PR frees once merged, in merge order.
const freedBy = (p: PR) => mergeOrder([...dependents(refOf(p))].map(find).filter((x): x is PR => x?.state === "open"));
const chainlet = (prs: PR[]) => `<div class="chainlet">${prs.map((p, i) => a(prUrl(p), icon(step(p).icon), `dot ${step(p).tone} ${joined(prs, i) ? "linked" : ""}`, tip(`#${p.number} ${p.title}\n${step(p).label}`))).join("")}</div>`;
function spark(days = 28, h = 30) {
  const by = new Map<string, number>(), now = Date.now();
  for (const p of merged()) if (p.mergedAt) { const d = new Date(p.mergedAt).toLocaleDateString("en-CA"); by.set(d, (by.get(d) ?? 0) + 1); }
  const n = Array.from({ length: days }, (_, i) => by.get(new Date(now - (days - 1 - i) * 864e5).toLocaleDateString("en-CA")) ?? 0), max = Math.max(1, ...n);
  return `<span class="spark" aria-hidden="true">${n.map((v, i) => `<i style="height:${v ? Math.max(3, (v / max) * h) : 1}px" class="${v ? "" : "zero"}"${tip(`${new Date(now - (days - 1 - i) * 864e5).toLocaleDateString(undefined, { day: "numeric", month: "short" })}: ${v || "none"}`, false)}></i>`).join("")}</span>`;
}
// Things that happened, from what GitHub already told us: reviews, merges, new PRs.
function activity(limit: number) {
  const ev: { at: string; html: string; p: PR }[] = [], week = Date.now() - 7 * 864e5;
  for (const p of [...own(), ...asked()]) {
    for (const v of p.review.reviews) if (v.at && +new Date(v.at) > week && !me.has(v.login.toLowerCase())) ev.push({ at: v.at, p, html: `${who(v.avatar, v.login)}<span><b>${esc(v.login)}</b> ${v.state === "APPROVED" ? "approved" : v.state === "CHANGES_REQUESTED" ? "asked for changes on" : "commented on"}` });
    if (+new Date(p.createdAt) > week && isMine(p)) ev.push({ at: p.createdAt, p, html: `<span class="mark neutral">${icon("open")}</span><span>You opened` });
  }
  for (const p of recent(7)) ev.push({ at: p.mergedAt!, p, html: `<span class="mark merged">${icon("merged")}</span><span>Merged` });
  return ev.sort((x, y) => y.at.localeCompare(x.at)).slice(0, limit).map((e) => `<li data-ref="${esc(refOf(e.p))}">${e.html} ${a(prUrl(e.p), `<span class="t">${title(e.p)}</span>`, "name")}</span><span class="num when">${age(e.at)}</span></li>`).join("") || `<li class="sub">Quiet week</li>`;
}
const greet = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };

// A few numbers, then cards of different weight: the next thing to do, groups, the rest, the week.
function overview() {
  const todo = todoList(), [now] = todo, still = waitList(), ready = own().filter((p) => step(p).key === "ready").length, m = list("merged:mine").loaded ? recent(28).length : "…";
  const tile = (to: string, n: number | string, l: string, i: string, tone: string, extra = "") => a(to, `<span class="tl"><span class="mark ${tone}">${icon(i)}</span>${l}</span><b>${n}</b>${extra}`, "tile");
  const groups = active().map((g) => { const nx = stats(g).prs.filter(yours).sort(byImpact)[0]; return `<li>${a(groupUrl(g), `<span class="t">${esc(short(g))}</span>`, "name")}${nx ? `<span class="tone ${step(nx).tone}">${esc(step(nx).label)}</span>` : `<span class="sub">${esc(stats(g).status.label)}</span>`}${bar(g)}</li>`; }).join("");
  return `<div class="ov bento"><header><h1>${greet()}</h1><p class="sub">${new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p></header>
    <div class="tiles">${tile(here({ view: "you" }, "/prs"), todo.length, "Need you", "bolt", todo.length ? "serious" : "neutral")}${tile(here({ view: "ready" }, "/prs"), ready, "Ready to merge", "check", "good")}${tile(here({ view: "waiting" }, "/prs"), still.length, "Waiting on others", "hourglass", "warning")}${tile(here({ state: "merged" }, "/prs"), m, "Merged in 4 weeks", "merged", "merged", spark())}</div>
    <div class="cards">
      <section class="bcard upnext">${now ? `<h2>Next up</h2><div class="top-line">${node(now)}<div><h3>${a(prUrl(now), title(now))}</h3><p>${ref(now)}${groupsOf(now)[0] ? `<span>${esc(short(groupsOf(now)[0]))}</span>` : ""}</p></div>${act(now)}</div>${freedBy(now).length ? `<div class="frees-line"><span>Unblocks ${freedBy(now).length}</span>${chainlet(freedBy(now))}</div>` : ""}` : `<h2>Next up</h2><p class="calm-line">${icon("check")}Nothing needs you</p>`}</section>
      <section class="bcard"><h2>${a("/groups", "Groups", "quiet")}</h2><ul class="glist">${groups || `<li class="sub">No groups yet</li>`}</ul></section>
      <section class="bcard"><h2>${a(here({ view: "you" }, "/prs"), "To do", "quiet")}<span class="num">${Math.max(0, todo.length - 1)}</span></h2><ul class="tlist">${todo.slice(1, 9).map((p) => `<li data-ref="${esc(refOf(p))}">${node(p)}${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}<span class="tone ${step(p).tone}">${esc(step(p).label)}</span></li>`).join("") || `<li class="sub">Nothing else</li>`}</ul>${todo.length > 9 ? a(here({ view: "you" }, "/prs"), `${todo.length - 9} more`, "quiet more") : ""}</section>
      <section class="bcard"><h2>This week</h2><ul class="feed">${activity(8)}</ul></section>
    </div></div>`;
}

// ------------------------------------------------------- groups, repositories --

function suggestions() {
  const source = list("open:all").loaded ? everyone() : own();
  const grouped = new Set(store.groups.flatMap((g) => g.prs.map((r) => r.toLowerCase())));
  return suggestGroups(source, grouped).filter((s) => !S.dismissed.has(s.key)).slice(0, 6);
}
function groupsPage() {
  const tr = (g: Group) => { const s = stats(g), n = g.archived ? undefined : s.prs.filter(yours).sort(byImpact)[0]; return `<tr data-href="${esc(groupUrl(g))}"><td class="g-name">${a(groupUrl(g), `<span class="t">${esc(short(g))}</span>`, "name")}<span class="t sub">${esc(about(g))}</span></td><td class="g-status">${g.archived ? "" : `<span class="step ${s.status.tone}">${icon(s.status.icon)}<span>${esc(s.status.label)}</span></span>`}</td><td class="g-next">${n ? a(groupUrl(g, n), `<span class="tone ${step(n).tone}">${esc(step(n).label)}</span>${ref(n)}`, "quiet") : ""}</td><td class="prog">${g.archived ? `<span class="num">${plural(g.prs.length, "PR")}</span>` : bar(g)}</td><td class="num g-when">${ago(g.updatedAt)}</td></tr>`; };
  const old = store.groups.filter((g) => g.archived), sug = suggestions();
  return `<div class="wide"><header class="page-head"><div><h1>Groups ${help("Pull requests made for one change, often across repositories.")}</h1></div><button class="btn primary" data-do="newgroup">${icon("plus")}New group</button></header>
    ${active().length ? `<table class="g"><thead><tr><th class="g-name">Group</th><th class="g-status">Status</th><th class="g-next">Next</th><th class="prog">Merged</th><th class="g-when">Updated</th></tr></thead><tbody>${active().map(tr).join("")}</tbody></table>` : !store.groupsLoaded ? skeleton(4) : empty("group", "No groups yet", "Select pull requests in the table and press <kbd>g</kbd>, or make one here.")}
    ${old.length ? `<button class="sec-head" data-do="archived" aria-expanded="${S.archived}">${icon("chevron", S.archived ? "turn" : "")}Archived<span class="num">${old.length}</span></button>${S.archived ? `<table class="g old"><tbody>${old.map(tr).join("")}</tbody></table>` : ""}` : ""}
    ${sug.length ? `<h2 class="sec-head">Suggested ${help("Open pull requests in different repositories that share a branch name or a ticket key like ABC-123.")}</h2><ul class="rows sug">${sug.map((s) => `<li><span class="node neutral">${icon("group")}</span><span class="name"><span class="t">${esc(s.name)}</span></span><span class="ref">${esc(s.why)} · ${plural(s.prs.length, "PR")}</span><button class="btn small" data-do="suggested" data-text="${esc(s.key)}">${icon("plus")}Create</button><button class="icon-btn" data-do="dismiss" data-text="${esc(s.key)}"${tip("Dismiss this suggestion")}>${icon("x")}</button></li>`).join("")}</ul>` : ""}</div>`;
}
const reposPage = () => `<div class="wide"><header class="page-head"><div><h1>Repositories ${help("The repositories whose pull requests the dashboard follows. Each is read with the gh account named beside it.")}</h1></div><button class="btn primary" data-do="addrepos">${icon("plus")}Add</button></header>${store.tracked.length ? `<table class="g repos"><thead><tr><th>Repository</th><th class="r-n">Your open PRs</th><th class="r-n">All open PRs</th><th class="r-acc">Account</th><th class="r-act"></th></tr></thead><tbody>${store.tracked.map((t) => { const to = here({ repo: t.repo, who: "all" }, "/prs"); return `<tr data-href="${esc(to)}"><td>${a(to, `<span class="t">${esc(t.repo)}</span>`, "name")}</td><td class="num">${own().filter((p) => sameRef(p.repo, t.repo)).length}</td><td class="num">${list("open:all").loaded ? everyone().filter((p) => sameRef(p.repo, t.repo)).length : "…"}</td><td class="ref">${esc(t.account)}</td><td class="r-act"><div>${out(`https://github.com/${t.repo}/pulls`, icon("external"), "icon-btn", tip(`${t.repo} on GitHub`))}<button class="icon-btn danger" data-do="untrack" data-text="${esc(t.repo)}"${tip(`Stop tracking ${t.repo}`)}>${icon("trash")}</button></div></td></tr>`; }).join("")}</tbody></table>` : list("open:mine").loaded ? empty("repo", "No repositories yet", `Pick the repositories to watch, from any gh account.<br><button class="btn primary" data-do="addrepos">${icon("plus")}Add repositories</button>`) : skeleton(4)}</div>`;

// ------------------------------------------------------------------ shell --

const theme = () => saved("theme", "system");
const paint = () => document.documentElement.classList.toggle("dark", theme() === "dark" || (theme() === "system" && matchMedia("(prefers-color-scheme: dark)").matches));
const NAV: [string, string, string][] = [["", "home", "Overview"], ["prs", "open", "Pull requests"], ["groups", "group", "Groups"], ["repos", "repo", "Repositories"]];
const ROWS = ".pane .item, tbody tr[data-ref], .line li[data-ref], .ov [data-ref]";
const display = () => `<h3>Show</h3>${check(S.drafts, "Drafts", 'data-do="show" data-text="drafts"')}${check(S.bots, "Bots", 'data-do="show" data-text="bots"')}<hr><h3>Theme</h3><div class="seg">${["light", "dark", "system"].map((t) => `<button data-do="theme" data-text="${t}" class="${theme() === t ? "on" : ""}" aria-pressed="${theme() === t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div><hr>
  <button role="menuitem" data-do="keys">${icon("terminal")}Keyboard shortcuts<kbd>?</kbd></button><button role="menuitem" data-do="refresh">${icon("refresh")}Update now<kbd>r</kbd></button><hr>
  <h3>Accounts</h3>${store.accounts.map((x) => out(`https://github.com/${x.login}`, `${who(`https://github.com/${x.login}.png?size=48`, x.login, x.ok ? `${x.login}${x.active ? ", the default account" : ""}` : `gh can't use ${x.login}`, x.ok ? "" : "critical")}<span class="t">${esc(x.login)}</span>${x.active ? `<span class="sub">default</span>` : ""}${x.ok ? "" : `<span class="tone critical">signed out</span>`}`, "acct", ' role="menuitem"')).join("") || `<p class="sub">No gh accounts</p>`}
  ${S.version ? `<hr>${out("https://github.com/shivamdevs/pr-dashboard/releases", `<span class="t">PR dashboard ${esc(S.version)}</span>`, "acct sub", ' role="menuitem"')}` : ""}`;

function render() {
  index();
  want("open:mine");
  want("open:all");
  want("merged:mine");
  const r = route(), rowed = !!document.activeElement?.closest("tbody"), was = document.activeElement?.id, focused = document.activeElement as HTMLElement | null;
  const grip = focused?.dataset?.do === "grip" ? focused.dataset.text : "", sel = find(q("pr")), g = r.page === "groups" && r.id ? groupById(r.id) : undefined;
  const scroll = $(".pane")?.scrollTop ?? 0, rscroll = $(".right")?.scrollTop ?? 0, key = `${r.page}/${r.id}`, prKey = q("pr");
  if (store.groupsLoaded && r.page === "groups" && r.id && !g) { history.replaceState(null, "", "/groups"); return render(); }
  if (r.page === "repos" && q("add")) { history.replaceState(null, "", "/repos"); setTimeout(openPicker); }
  // Groups' PRs come by reference; what's needed too, to say whether it has merged.
  loadRefs([...(g ? g.prs : r.page === "" || r.page === "groups" ? active().flatMap((x) => x.prs) : []), ...(q("pr") ? [q("pr")] : []), ...store.needs.map((x) => x.on)]);
  const app = $("#app"), same = app.dataset.key === key, n = own().filter(needsYou).length + asked().length;
  const page = r.page === "prs" ? blocked() || (sel || !q("pr") ? prsPage(sel) : skeleton())
    : r.page === "repos" ? reposPage()
    : r.page === "groups" && r.id ? (!g ? skeleton() : sel ? beside(`${a(groupUrl(g), icon("back"), "icon-btn", tip("The whole group  Esc"))}<h1 class="t">${esc(short(g))}</h1><span class="spacer"></span>${bar(g)}<button class="icon-btn" data-do="copy" data-text="${esc(urls(inOrder(g).map(refOf)))}"${tip("Copy URLs")}>${icon("link")}</button>`, inOrder(g), sel, true) : groupPage(g))
    : r.page === "groups" ? groupsPage()
    : r.page === "" ? blocked() || overview()
    : empty("search", "Nothing at this address", `<a class="btn" href="/">Go to the overview</a>`);
  app.innerHTML = `<header class="top"><a class="logo" href="/"${tip("Overview")}>${icon("open")}</a><nav class="seg" aria-label="Main">${NAV.map(([p, i, l]) => a(`/${p}`, `${icon(i)}<span class="lbl">${l}</span>${p === "prs" && n ? `<em>${n}</em>` : ""}`, r.page === p ? "on" : "", `${r.page === p ? ' aria-current="page"' : ""}${p === "prs" && n ? tip(`Pull requests: ${n} need you`, false) : ""}`)).join("")}</nav><span class="spacer"></span>
      <button id="status" data-do="refresh"></button><button class="btn" data-do="palette">${icon("search")}<span class="lbl">Go to</span><kbd>⌘K</kbd></button>
      ${menu("settings", `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h6M12 5h2M2 11h2M8 11h6"/><circle cx="10" cy="5" r="1.9"/><circle cx="6" cy="11" r="1.9"/></svg>`, display(), "icon-btn", tip("Display"))}</header>
    <main>${r.page === "repos" || r.page === "prs" || r.page === "" ? alerts() : ""}${page}</main>${S.picked.size ? `<div class="bulk" role="toolbar" aria-label="Selected"><b>${S.picked.size} selected</b><button class="btn" data-do="copy" data-text="${esc(urls([...S.picked]))}">${icon("link")}Copy URLs</button><button class="btn" data-do="togroup">${icon("group")}Add to group</button>${shared().slice(0, 1).map((x) => `<button class="btn" data-do="drop" data-id="${esc(x.id)}" data-text="${esc([...S.picked].join(" "))}">${icon("x")}Remove from ${esc(short(x))}</button>`).join("")}<button class="icon-btn" data-do="unpick"${tip("Clear  Esc")}>${icon("x")}</button></div>` : ""}`;
  status();
  document.body.classList.toggle("has-pr", !!$(".split"));
  document.body.classList.toggle("bulk-on", S.picked.size > 0);
  if (same) { if ($(".pane")) $(".pane").scrollTop = scroll; if ($(".right") && app.dataset.pr === prKey) $(".right").scrollTop = rscroll; }
  else { scrollTo(0, 0); S.cursor = ""; }
  if (sel && app.dataset.pr !== prKey) $(".item.on")?.scrollIntoView({ block: "nearest" });
  app.dataset.key = key;
  app.dataset.pr = prKey;
  if (S.cursor) { const c = $$(ROWS).find((x) => x.dataset.ref === S.cursor); c ? c.classList.add("cursor") : (S.cursor = ""); if (c && rowed && c.tagName === "TR") c.focus({ preventScroll: true }); }
  if (was === "q") { const i = $<HTMLInputElement>("#q"); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); }
  if (grip) $$(".grip").find((x) => x.dataset.text === grip)?.focus();
  if (S.menu && focused?.closest(".menu")) $(".menu button, .menu a")?.focus();
  hideStaleTip();
  // What's on screen gets its reviews and checks first.
  showing([...(q("pr") ? [q("pr")] : []), ...$$("[data-ref]").map((x) => x.dataset.ref!)]);
  document.title = `${n ? `(${n}) ` : ""}${sel ? shortRef(refOf(sel)) : g ? short(g) : NAV.find((x) => x[0] === r.page)?.[2] ?? "Overview"} · PR dashboard`;
}

// ---------------------------------------------------------------- changes --

const fail = (e: unknown) => notify((e as Error)?.message || "That didn't work");
const toast = (text: string, undo?: () => Promise<unknown>) => notify(text, undo ? "Undo" : undefined, undo && (() => void undo().catch(fail)));
// Every change says what it did. One that adds or moves something can be taken back;
// one that removes something asks first instead (and has no Undo).
async function change(text: string, run: () => Promise<unknown>, undo?: () => Promise<unknown>) {
  try {
    await run();
    toast(text, undo);
  } catch (e) {
    fail(e);
  }
}
const addTo = (g: Group, refs: string[]) => {
  const fresh = refs.filter((r) => !g.prs.some((x) => sameRef(x, r)));
  if (!fresh.length) return toast(`Already in ${short(g)}`);
  S.picked.clear();
  return change(`Added ${fresh.length > 1 ? plural(fresh.length, "PR") : shortRef(fresh[0])} to ${short(g)}`, () => patchGroup(g.id, { add: fresh }), () => patchGroup(g.id, { remove: fresh }));
};
const newGroup = (name: string, refs: string[], open = false) => {
  S.picked.clear();
  let made: Group | undefined;
  return change(`Created ${name}`, async () => { made = await createGroup(name, "", refs); if (open) go(groupUrl(made)); }, async () => { if (!made) return; await deleteGroup(made.id); if (route().id === made.id) go("/groups"); });
};
async function drop(id: string, refs: string[]) {
  const g = groupById(id);
  if (!g) return false;
  const what = refs.length > 1 ? plural(refs.length, "PR") : shortRef(refs[0]);
  const ok = await confirmAction({
    title: `Remove ${what} from ${short(g)}?`,
    body: `${refs.length > 1 ? `${refs.map((r) => shortRef(r)).join(", ")} leave the group. ` : ""}The pull request${refs.length > 1 ? "s stay" : " stays"} as ${refs.length > 1 ? "they are" : "it is"} on GitHub, and you can add ${refs.length > 1 ? "them" : "it"} back with Add PR.`,
    action: "Remove", iconName: "x", ready: true,
  });
  if (!ok) return false;
  S.picked.clear();
  if (refs.some((x) => sameRef(x, q("pr"))) && route().page === "groups") go(here({ pr: "" }));
  await change(`Removed ${what} from ${short(g)}`, () => patchGroup(id, { remove: refs }));
  return true;
}
// The groups every selected PR is in.
const shared = () => active().filter((g) => S.picked.size && [...S.picked].every((r) => g.prs.some((x) => sameRef(x, r))));
// A new place in the group's order, saved as its custom order. While dragging, rows move
// in the page and nothing is sent until the drop.
let draft: string[] | null = null;
function reorder(name: string, to: number, dragging = false) {
  const g = groupById(route().id);
  if (!g) return;
  const order = [...(draft ?? inOrder(g).map(refOf))], from = order.indexOf(name);
  if (to < 0 || to >= order.length || from < 0 || from === to) return;
  order.splice(to, 0, order.splice(from, 1)[0]);
  if (!dragging) return saveOrder(g, order);
  draft = order;
  const box = $(".line"), byRef = new Map($$(".line li[data-ref]").map((x) => [x.dataset.ref!, x]));
  for (const r of order) { const li = byRef.get(r); if (li && box) box.insertBefore(li, $(".line li.gone")); }
}
function saveOrder(g: Group, order: string[]) {
  const before = [...g.prs], sort = g.sort, all = [...order, ...stats(g).missing];
  // Drawn at once; the server's answer follows.
  g.prs = all;
  g.sort = "custom";
  render();
  change("Order saved as custom", () => patchGroup(g.id, { order: all, sort: "custom" }), () => patchGroup(g.id, { order: before, sort: sort === "custom" ? "custom" : "merge" }));
}

// ---------------------------------------------------------------- palette --

type Hit = { l: string; s: string; i: string; h: string; run: () => void };
let hit = 0, source: () => Hit[] = () => [], typed: ((text: string) => Hit | undefined) | undefined;
const prHits = (prs: PR[], run: (p: PR) => void): Hit[] => prs.map((p) => ({ l: title(p), s: ref(p), i: step(p).icon, h: `${p.title} ${refOf(p)} ${p.head}`, run: () => run(p) }));
const groupHits = (run: (g: Group) => void): Hit[] => active().map((g) => ({ l: esc(short(g)), s: `<span class="ref">Group</span>`, i: "group", h: g.name, run: () => run(g) }));
const hits = () => {
  const text = $<HTMLInputElement>("#pq").value.trim(), words = text.toLowerCase().split(/\s+/), found = source().filter((x) => words.every((w) => x.h.toLowerCase().includes(w))).slice(0, 9), extra = text && typed?.(text);
  return extra ? [...found, extra] : found;
};
function ask(placeholder: string, from: () => Hit[], make?: typeof typed, value = "") {
  source = from;
  typed = make;
  hit = 0;
  if (S.menu) { S.menu = ""; render(); }
  const d = $<HTMLDialogElement>("#palette");
  d.innerHTML = `<label>${icon("search")}<input id="pq" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off" value="${esc(value)}"></label><div id="hits" role="listbox"></div>`;
  if (!d.open) d.showModal();
  $<HTMLInputElement>("#pq").focus();
  $<HTMLInputElement>("#pq").select();
  draw();
}
const draw = () => { $("#hits").innerHTML = hits().map((h, i) => `<button role="option" aria-selected="${i === hit}" data-do="hit" data-text="${i}" class="${i === hit ? "on" : ""}">${icon(h.i)}<span class="t">${h.l}</span>${h.s}</button>`).join("") || empty("search", "No match"); };
const choose = (i: number) => { const h = hits()[i]; if (h) { $<HTMLDialogElement>("#palette").close(); h.run(); } };
const anyPr = () => [...own(), ...everyone().filter((p) => !isMine(p))];
const goTo = () => ask("Go to a pull request, group or page", () => [...NAV.map(([p, i, l]) => ({ l, s: "", i, h: l, run: () => go(`/${p}`) })), ...groupHits((g) => go(groupUrl(g))), ...prHits(anyPr(), (p) => go(prUrl(p)))]);
const toGroup = (refs: string[]) => refs.length && ask(`Add ${refs.length > 1 ? plural(refs.length, "PR") : shortRef(refs[0])} to a group, or type a new name`, () => groupHits((g) => addTo(g, refs)), (name) => ({ l: `New group “${esc(name)}”`, s: "", i: "plus", h: name, run: () => newGroup(name, refs) }));
// A pasted link or owner/repo#1, for a PR the lists don't have.
const typedRef = (text: string, run: (ref: string) => void): Hit | undefined => {
  const m = text.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/) ?? text.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  return m ? { l: `Add ${esc(`${m[1]}#${m[2]}`)}`, s: "", i: "plus", h: text, run: () => run(`${m[1]}#${m[2]}`) } : undefined;
};
const reloadLists = () => { for (const key of store.lists.keys()) loadList(key, true); };

const DOES: Record<string, (el: HTMLElement) => void> = {
  refresh: () => { S.menu = ""; refreshAll(); loadRunning(); render(); },
  copy: (el) => { const t = el.dataset.text!; copy(t, t.startsWith("- ") ? plural(t.split("\n").length, "URL") : "the link"); },
  menu: (el) => { S.menu = S.menu === el.dataset.text ? "" : el.dataset.text!; render(); if (S.menu) $(".menu button, .menu a")?.focus(); },
  sort: (el) => { const k = el.dataset.text!; S.dir = S.sort === k ? -S.dir : 1; S.sort = k; render(); },
  filter: (el) => { const k = el.dataset.key!, v = new Set(picked(k)), x = el.dataset.text!, m = S.menu; v.has(x) ? v.delete(x) : v.add(x); history.replaceState(null, "", here({ [k]: [...v].join(",") })); S.menu = m; render(); },
  clear: (el) => go(here({ [el.dataset.key!]: "" }), true),
  clearall: () => go(here({ repo: "", in: "", by: "", q: "" }), true),
  pick: (el) => { const k = el.dataset.text!; S.cursor = S.anchor = k; S.picked.has(k) ? S.picked.delete(k) : S.picked.add(k); render(); },
  pickall: () => { const all = $$("tbody tr[data-ref]").map((x) => x.dataset.ref!); all.every((x) => S.picked.has(x)) ? S.picked.clear() : all.forEach((x) => S.picked.add(x)); render(); },
  unpick: () => { S.picked.clear(); render(); },
  show: (el) => { const k = el.dataset.text as "drafts" | "bots"; S[k] = !S[k]; localStorage.setItem(`ui:${k}`, S[k] ? "1" : "0"); render(); },
  theme: (el) => { localStorage.setItem("ui:theme", el.dataset.text!); paint(); render(); },
  archived: () => { S.archived = !S.archived; render(); },
  palette: goTo,
  hit: (el) => choose(+el.dataset.text!),
  addrepos: () => { S.menu = ""; openPicker(); },
  order: (el) => {
    const g = groupById(el.dataset.id!);
    if (!g || isCustom(g) === (el.dataset.text === "custom")) return;
    if (el.dataset.text === "custom") return saveOrder(g, inOrder(g).map(refOf));
    change("Back to merge order", () => patchGroup(g.id, { sort: "merge" }), () => patchGroup(g.id, { sort: "custom" }));
  },
  add: (el) => {
    const g = groupById(el.dataset.id!);
    if (!g) return;
    S.menu = "";
    ask(`Add a pull request to ${short(g)}: search, or paste its link`, () => prHits(anyPr().filter((p) => !g.prs.some((r) => sameRef(r, refOf(p)))), (p) => addTo(g, [refOf(p)])), (text) => typedRef(text, (r) => addTo(g, [r])));
  },
  rename: (el) => {
    const g = groupById(el.dataset.id!);
    if (!g) return;
    const was = g.name;
    ask("New name", () => [], (name) => ({ l: `Rename to “${esc(name)}”`, s: "", i: "edit", h: name, run: () => change("Renamed", () => patchGroup(g.id, { name }), () => patchGroup(g.id, { name: was })) }), was);
  },
  describe: (el) => {
    const g = groupById(el.dataset.id!);
    if (!g) return;
    const was = g.description;
    ask("What this group is for", () => (was ? [{ l: "Remove the description", s: "", i: "x", h: "", run: () => change("Description removed", () => patchGroup(g.id, { description: "" }), () => patchGroup(g.id, { description: was })) }] : []), (text) => ({ l: `Describe it as “${esc(text)}”`, s: "", i: "edit", h: text, run: () => change("Description saved", () => patchGroup(g.id, { description: text }), () => patchGroup(g.id, { description: was })) }), was);
  },
  archive: (el) => {
    const g = groupById(el.dataset.id!);
    if (!g) return;
    const was = g.archived;
    S.menu = "";
    change(was ? `${short(g)} is active again` : `Archived ${short(g)}`, () => patchGroup(g.id, { archived: !was }), () => patchGroup(g.id, { archived: was }));
  },
  delgroup: async (el) => {
    const g = groupById(el.dataset.id!);
    if (!g) return;
    S.menu = "";
    render();
    const ok = await confirmAction({ title: `Delete the group ${g.name}?`, body: `The group and its list of ${plural(g.prs.length, "pull request")} go, and this can't be undone. The pull requests stay as they are on GitHub. To keep it out of the way instead, archive it.`, action: "Delete group" });
    if (!ok) return;
    change(`Deleted ${short(g)}`, async () => { await deleteGroup(g.id); go("/groups"); });
  },
  newgroup: () => ask("Name the new group", () => [], (name) => ({ l: `Create “${esc(name)}”`, s: "", i: "plus", h: name, run: () => newGroup(name, [], true) })),
  suggested: (el) => { const s = suggestions().find((x) => x.key === el.dataset.text); if (s) newGroup(s.name, s.prs.map(refOf), true); },
  dismiss: (el) => { S.dismissed.add(el.dataset.text!); localStorage.setItem("dismissed-suggestions", JSON.stringify([...S.dismissed])); render(); },
  togroup: (el) => toGroup(el.dataset.id ? [el.dataset.id] : [...S.picked]),
  depend: (el) => {
    const p = find(el.dataset.id!);
    if (!p) return;
    const no = new Set([refOf(p).toLowerCase(), ...dependents(refOf(p)), ...dependencies(p).map((d) => d.ref.toLowerCase())]), near = new Set(groupsOf(p).flatMap((g) => g.prs.map((r) => r.toLowerCase())));
    const link = (on: string) => change(`${shortRef(refOf(p))} now waits for ${shortRef(on)}`, () => patchNeeds(refOf(p), { add: [on] }), () => patchNeeds(refOf(p), { remove: [on] }));
    // Its own group first; a PR that already waits on this one would make a circle.
    ask(`${shortRef(refOf(p))} depends on…`, () => prHits(anyPr().filter((x) => !no.has(refOf(x).toLowerCase())).sort((x, y) => +near.has(refOf(y).toLowerCase()) - +near.has(refOf(x).toLowerCase())), (x) => link(refOf(x))), (text) => typedRef(text, (r) => (no.has(r.toLowerCase()) ? toast("That would make a circle") : link(r))));
  },
  unlink: async (el) => {
    const pr = el.dataset.id!, on = el.dataset.text!;
    const ok = await confirmAction({ title: `Remove this dependency?`, body: `${shortRef(pr)} will no longer wait for ${shortRef(on)} to merge. You can add it back under Depends on.`, action: "Remove", iconName: "x", ready: true });
    if (ok) change("Dependency removed", () => patchNeeds(pr, { remove: [on] }));
  },
  drop: (el) => void drop(el.dataset.id!, el.dataset.text!.split(" ")),
  untrack: async (el) => {
    const repo = el.dataset.text!, n = list("open:all").prs.filter((p) => p.repo === repo).length || own().filter((p) => p.repo === repo).length;
    const ok = await confirmAction({ title: `Stop tracking ${repo}?`, body: `${n ? `Its ${plural(n, "open pull request")} will leave the dashboard. ` : ""}Groups keep their pull requests from it. Nothing changes on GitHub, and you can add it back.`, action: "Stop tracking" });
    if (!ok) return;
    change(`Stopped tracking ${repo}`, async () => {
      store.tracked = (await api("/api/tracked", { method: "DELETE", body: { repo } })).tracked;
      for (const e of store.lists.values()) e.prs = e.prs.filter((p) => p.repo !== repo);
      reloadLists();
    });
  },
  grip: () => {},
  keys: () => {
    const d = $<HTMLDialogElement>("#palette");
    S.menu = "";
    render();
    d.innerHTML = `<div class="keys"><h2>Keyboard shortcuts</h2><dl>${[["⌘ K", "Go to anything"], ["1 – 4", "Switch page"], ["/", "Filter, then ↓ into the list"], ["r", "Update now"], ["↑ ↓", "Move, also j and k"], ["Home End", "First, last"], ["↵", "Open; again for GitHub"], ["o", "Open on GitHub"], ["Esc", "Step back"], ["Space", "Select, also x"], ["⇧ ↑ ↓", "Select more"], ["⌘ A", "Select all"], ["c", "Copy the link, or the selected ones"], ["g", "Add to a group"], ["d", "Depends on…"], ["⌫", "Remove from the group"], ["⌥ ↑ ↓", "Move within the group"]].map(([k, l]) => `<dt><kbd>${k}</kbd></dt><dd>${l}</dd>`).join("")}</dl></div>`;
    d.showModal();
  },
};

// ----------------------------------------------------------------- events --

document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement, b = t.closest<HTMLElement>("[data-do]"), act = t.closest<HTMLElement>("[data-action]"), l = t.closest("a");
  if (t.id === "palette") return $<HTMLDialogElement>("#palette").close();
  if (act) return actions.get(act.dataset.action!)?.(act, e);
  if (b) { hideTip(); return DOES[b.dataset.do!]?.(b); }
  if (l) {
    if (!l.target && l.origin === location.origin && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented) { e.preventDefault(); go(l.getAttribute("href")!); }
    return;
  }
  if (t.closest("dialog")) return;
  // A click beside an open menu only closes it.
  if (S.menu && !t.closest(".menu")) { S.menu = ""; return render(); }
  const tr = t.closest<HTMLElement>("tr[data-ref], tr[data-href]");
  if (tr) S.cursor = tr.dataset.ref ?? "";
  if (tr && !t.closest("input, td.r-act") && !getSelection()?.toString()) { const p = tr.dataset.ref ? find(tr.dataset.ref) : undefined; return go(tr.dataset.href ?? (p ? prUrl(p) : location.pathname)); }
  if (S.menu && !t.closest(".menu")) { S.menu = ""; render(); }
});
document.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === "q") { history.replaceState(null, "", here({ q: t.value })); render(); }
  if (t.id === "pq") { hit = 0; draw(); }
});
document.addEventListener("pointerdown", (e) => {
  const grip = (e.target as HTMLElement).closest<HTMLElement>(".grip"), g = groupById(route().id);
  if (!grip || e.button || !g) return;
  e.preventDefault();
  grip.focus();
  const name = grip.dataset.text!, first = inOrder(g).map(refOf).join();
  S.cursor = name;
  S.drag = name;
  draft = null;
  grip.closest("li")?.classList.add("drag");
  hideTip();
  const over = (ev: PointerEvent) => {
    const i = $$(".line li[data-ref]").findIndex((x) => { const b = x.getBoundingClientRect(); return ev.clientY >= b.top && ev.clientY < b.bottom; });
    if (i >= 0) reorder(name, i, true);
    if (ev.clientY < 90) scrollBy(0, -12);
    if (ev.clientY > innerHeight - 90) scrollBy(0, 12);
  };
  const end = (keep: boolean) => {
    removeEventListener("pointermove", over); removeEventListener("pointerup", up); removeEventListener("pointercancel", cancel); removeEventListener("keydown", escape, true);
    const order = draft;
    S.drag = "";
    draft = null;
    if (keep && order && order.join() !== first) saveOrder(g, order);
    else render();
  };
  const up = () => end(true), cancel = () => end(false), escape = (k: KeyboardEvent) => { if (k.key === "Escape") { k.stopPropagation(); end(false); } };
  addEventListener("pointermove", over); addEventListener("pointerup", up); addEventListener("pointercancel", cancel); addEventListener("keydown", escape, true);
});
document.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement, d = $<HTMLDialogElement>("#palette"), r = route();
  if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); return d.open ? d.close() : goTo(); }
  if (d.open) {
    const n = $("#pq") ? hits().length : 0;
    if (n && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); hit = (hit + (e.key === "ArrowDown" ? 1 : n - 1)) % n; draw(); }
    if (n && e.key === "Enter") { e.preventDefault(); choose(hit); }
    return;
  }
  if (document.querySelector("dialog[open]") || S.drag) return;
  if (/INPUT|SELECT|TEXTAREA/.test(t.tagName) && (t as HTMLInputElement).type !== "checkbox") {
    if (e.key === "Escape") t.blur();
    if (t.id === "q" && (e.key === "ArrowDown" || e.key === "Enter")) { e.preventDefault(); const x = $("tbody tr[data-ref]"); if (x) { S.cursor = x.dataset.ref!; render(); $("tbody tr.cursor")?.focus(); } }
    return;
  }
  if (S.menu && e.key === "Escape") { S.menu = ""; render(); return; }
  if (S.menu && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    const items = $$(".menu button, .menu a"), at = items.indexOf(document.activeElement as HTMLElement);
    return items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  }
  const items = $$(ROWS), open = q("pr"), cur = open || S.cursor, at = items.findIndex((x) => sameRef(x.dataset.ref ?? "", cur)), inTable = r.page === "prs" && !open, refs = items.map((x) => x.dataset.ref!);
  if ((e.metaKey || e.ctrlKey) && e.key === "a" && inTable) { e.preventDefault(); refs.forEach((x) => S.picked.add(x)); return render(); }
  if (e.metaKey || e.ctrlKey) return;
  const way = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
  if (t.dataset?.do === "grip" && way) { e.preventDefault(); return reorder(t.dataset.text!, refs.indexOf(t.dataset.text!) + way); }
  if (e.altKey) { if (way && r.id && !open && at >= 0) { e.preventDefault(); reorder(refs[at], at + way); } return; }
  if ((way || e.key === "Home" || e.key === "End") && items.length) {
    e.preventDefault();
    const to = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : Math.max(0, Math.min(items.length - 1, at < 0 ? 0 : at + way));
    if (open) { const p = find(refs[to]); return p ? go(prUrl(p), true) : undefined; }
    // Shift grows or shrinks the selection from where it started.
    if (e.shiftKey && inTable && at >= 0) {
      if (!S.anchor || !refs.includes(S.anchor)) S.anchor = cur;
      const from = refs.indexOf(S.anchor), span = (x: number) => refs.slice(Math.min(from, x), Math.max(from, x) + 1);
      span(at).forEach((x) => S.picked.delete(x));
      span(to).forEach((x) => S.picked.add(x));
      S.cursor = refs[to];
      render();
    } else { S.anchor = ""; items[at]?.classList.remove("cursor"); S.cursor = refs[to]; items[to].classList.add("cursor"); }
    const el = $$(ROWS)[to];
    if (el.tagName === "TR") { $$("tbody tr[tabindex='0']").forEach((x) => (x.tabIndex = -1)); el.tabIndex = 0; el.focus({ preventScroll: true }); } else (document.activeElement as HTMLElement)?.blur?.();
    el.scrollIntoView({ block: "nearest" });
    hideTip();
    return;
  }
  if (/^[1-4]$/.test(e.key) && !e.altKey) return go(`/${NAV[+e.key - 1][0]}`);
  if (e.key === "/") { e.preventDefault(); return $("#q") ? $("#q").focus() : goTo(); }
  if (e.key === "?") return DOES.keys(t);
  if (e.key === "r") return DOES.refresh(t);
  const p = find(cur), many = inTable && S.picked.size ? [...S.picked] : p ? [refOf(p)] : [], el = (dataset: Record<string, string>) => ({ dataset }) as unknown as HTMLElement;
  if (p && e.key === "Enter" && !/^(A|BUTTON|SUMMARY|INPUT)$/.test(t.tagName)) return open ? void window.open(p.url, "_blank", "noreferrer") : go(prUrl(p));
  if (p && inTable && (e.key === "x" || (e.key === " " && !/^(A|BUTTON|INPUT)$/.test(t.tagName)))) { e.preventDefault(); return DOES.pick(el({ text: refOf(p) })); }
  if (p && e.key === "o") return void window.open(p.url, "_blank", "noreferrer");
  if (many.length && e.key === "c") return DOES.copy(el({ text: many.length > 1 || S.picked.size ? urls(many) : p!.url }));
  if (many.length && e.key === "g") { e.preventDefault(); return toGroup(many); }
  if (p && e.key === "d") { e.preventDefault(); return DOES.depend(el({ id: refOf(p) })); }
  if (e.key === "Backspace" || e.key === "Delete") {
    const g = inTable && S.picked.size ? shared()[0]?.id : r.page === "groups" ? r.id : "";
    if (g && many.length) {
      const next = refs[at + 1] ?? refs[at - 1] ?? "";
      e.preventDefault();
      drop(g, many).then((ok) => { if (ok && !open && !inTable) { S.cursor = next; render(); } });
    }
    return;
  }
  if (e.key === "Escape") {
    if (S.picked.size) DOES.unpick(t);
    else if (open) { S.cursor = open; go(here({ pr: "" })); }
    else if (S.cursor) { S.cursor = ""; (document.activeElement as HTMLElement)?.blur?.(); $(".cursor")?.classList.remove("cursor"); }
    else if (r.id) go("/groups");
  }
});
addEventListener("popstate", () => { S.menu = ""; render(); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { paint(); render(); });
document.addEventListener("error", (e) => { const i = e.target as HTMLElement; if (i.tagName === "IMG" && i.parentElement?.classList.contains("ava")) i.remove(); }, true);

// ------------------------------------------------------------------ start --

const loadRunning = () => api("/api/running").then((r: Running[]) => { S.running = r; render(); }).catch(() => {});
// Kept current: every two minutes while it's in front, and on coming back to the tab.
setInterval(() => document.visibilityState === "visible" && refreshAll(), 120_000);
setInterval(status, 30_000);
document.addEventListener("visibilitychange", () => {
  const at = lastFetched();
  if (document.visibilityState === "visible" && at && Date.now() - new Date(at).getTime() > 60_000) { refreshAll(); loadRunning(); }
});
// Icons in the static markup (the dialogs): <i data-icon="name"></i>.
for (const slot of document.querySelectorAll<HTMLElement>("i[data-icon]")) slot.outerHTML = icon(slot.dataset.icon!);
paint();
installTooltips();
wirePicker();
onChange(render);
render();
loadAccounts();
loadGroups();
loadRunning();
api("/api/health").then((h) => { S.version = h.version; }).catch(() => {});
