// The overhaul, second round: one app from the pages picked in the first.
//   /              what to do now, then the rest by kind of work
//   /prs           the table: views, filters, bulk actions
//   /groups        the groups, and /groups/<id> one group's merge order
// A PR opens beside whichever list it was clicked in (?pr=owner/repo#1).
import { esc, icon } from "../src/web/lib";
import { ago, age, plural } from "../src/web/format";
import {
  ciView, dependencies, dependents, groupStats, isBot, linkPrs, mergeOrder, neededBy, needsYou, nextStep, refOf, reviewView, sameRef, shortRef, useLinks, WAITING,
  type Group, type Links, type Need, type PR, type Tracked,
} from "../src/web/model";

type Mode = "live" | "loading" | "partial" | "down" | "clear";
type Running = { repo: string; branch: string; kind: string; name: string; state: string; url: string; behind: number };
const $ = <T extends HTMLElement>(q: string) => document.querySelector(q) as T;
const $$ = (q: string) => [...document.querySelectorAll<HTMLElement>(q)];
const saved = (k: string, d: string) => localStorage.getItem(`mock-${k}`) ?? d;
const S = {
  mine: [] as PR[], all: [] as PR[], refs: [] as PR[], groups: [] as Group[], needs: [] as Need[], tracked: [] as Tracked[], me: [] as string[], running: [] as Running[],
  at: "", error: "", ready: false, jobs: new Map<number, string>(), warn: "", mergedPrs: null as PR[] | null, cursor: "", anchor: "", allLoaded: false, mode: "live" as Mode,
  sort: "attention", dir: 1, picked: new Set<string>(), menu: "", drafts: saved("drafts", "1") === "1", bots: saved("bots", "0") === "1", archived: false, drag: "",
};
let links: Links = { of: new Map(), neededBy: new Map() };
useLinks(() => links);

// ------------------------------------------------------------------- data --

let job = 0;
// Every request says what it is for; the header shows it while it runs.
const get = async (path: string, doing: string) => {
  const id = ++job; S.jobs.set(id, doing); status();
  try {
    const r = await fetch(path), body = await r.json();
    if (!r.ok) throw new Error(body.error ?? r.statusText);
    return body;
  } finally { S.jobs.delete(id); status(); }
};
const statusFace = () => {
  const jobs = [...new Set(S.jobs.values())], loading = S.mode === "loading" ? "Loading your pull requests" : "";
  if (S.mode === "down") return { cls: "bad", i: icon("conflict"), t: "Can't reach the dashboard", tip: "Click to try again" };
  if (loading || jobs.length) return { cls: "on", i: "<i class='spin'></i>", t: loading || jobs[0], tip: jobs.length > 1 ? `${jobs.join("\n")}` : "Reading from GitHub" };
  if (S.mode === "partial") return { cls: "bad", i: icon("conflict"), t: "2 repositories didn't load", tip: "Click to try again" };
  if (S.error || S.warn) return { cls: "bad", i: icon("conflict"), t: S.error ? "Can't reach the dashboard" : S.warn, tip: "Click to try again" };
  return { cls: "", i: icon("refresh"), t: S.at ? `Updated ${ago(S.at)}` : "Update", tip: "Update now  r" };
};
const status = () => { const el = $("#status"); if (!el) return; const f = statusFace(); el.className = `status ${f.cls}`; el.dataset.tip = f.tip; el.setAttribute("aria-label", f.t); el.innerHTML = `${f.i}<span class="lbl">${esc(f.t)}</span>`; };
setInterval(status, 30_000);
let known = new Map<string, PR>();
const relink = () => {
  known = new Map();
  for (const p of [...S.all, ...S.refs, ...S.mine]) { const k = refOf(p).toLowerCase(), had = known.get(k); if (!had || had.partial || !p.partial) known.set(k, p); }
  links = linkPrs(known.values(), S.needs);
};
const find = (ref: string) => known.get(ref.toLowerCase());
const refsUrl = (refs: string[]) => `/api/prs/refs?refs=${encodeURIComponent(refs.join(","))}`;
// Lists first; review, CI and merge state for the ones still missing them follow.
async function fill(prs: PR[], whose: string) {
  const left = prs.filter((p) => p.partial).map(refOf);
  for (let i = 0; i < left.length; i += 40) {
    const got = (await get(refsUrl(left.slice(i, i + 40)), `Checking CI and reviews on ${whose} PRs${left.length > 40 ? `, ${i} of ${left.length}` : ""}`)).prs as PR[];
    S.refs = [...S.refs.filter((p) => !got.some((x) => sameRef(refOf(x), refOf(p)))), ...got];
    relink(); render();
  }
}
const failed = (what: string) => () => { S.warn = `Couldn't load ${what}`; status(); };
const fillAll = () => fill(S.all.map(live), "everyone's").catch(failed("CI and reviews"));
async function load(now = false) {
  try {
    const [open, g] = await Promise.all([get(`/api/prs?state=open&who=mine${now ? "&fresh=1" : ""}`, S.at ? "Updating your pull requests" : "Loading your pull requests"), get("/api/groups", "Loading groups")]);
    Object.assign(S, { mine: open.prs, tracked: open.tracked, me: open.me, at: open.fetchedAt, groups: g.groups, needs: g.needs ?? [], error: "", warn: "", ready: true });
    relink(); render();
    const refs = [...new Set(S.groups.filter((x) => !x.archived).flatMap((x) => x.prs))].filter((r) => !find(r));
    if (refs.length) { S.refs = (await get(refsUrl(refs), "Loading PRs in your groups")).prs; relink(); render(); }
    fill(S.mine, "your").catch(failed("CI and reviews"));
    get("/api/prs?state=merged&who=mine", "Loading what you merged").then((r) => { S.mergedPrs = r.prs; render(); }).catch(failed("merged PRs"));
    get("/api/running", "Finding previews on this Mac").then((r) => { S.running = r; render(); }).catch(failed("previews"));
    get("/api/prs?state=open&who=all", "Loading everyone's pull requests").then((r) => { S.all = r.prs; S.allLoaded = true; relink(); render(); if (route().q.get("who") === "all") fillAll(); }).catch(failed("everyone's PRs"));
  } catch (e) { S.error = (e as Error).message; S.ready = true; render(); }
}
const live = (p: PR) => find(refOf(p)) ?? p;
const shown = (p: PR) => (S.drafts || !p.draft) && (S.bots || !isBot(p)) && (S.mode !== "partial" || !/documentation|rekori/.test(p.repo));
const own = () => S.mine.map(live).filter((p) => p.state === "open" && shown(p)).filter((p) => S.mode !== "clear" || !needsYou(p));
const everyone = () => S.all.map(live).filter((p) => p.state === "open" && shown(p));
// Someone else's PR that asks one of your accounts for a review.
const asked = () => (S.mode === "clear" ? [] : everyone().filter((p) => !S.me.includes(p.author.login) && p.review.requested.some((r) => S.me.includes(r.name))));
const active = () => S.groups.filter((g) => !g.archived);
const groupsOf = (p: PR) => active().filter((g) => g.prs.some((r) => sameRef(r, refOf(p))));
const stats = (g: Group) => groupStats(g, find, false);
const unblocks = (p: PR) => [...dependents(refOf(p))].filter((r) => find(r)?.state === "open").length;
const short = (g: Group) => { const [x, ...rest] = g.name.split(" · "); return x.length < 4 && rest.length ? rest.join(" · ") : x; };
const about = (g: Group) => (g.name.startsWith(short(g)) ? g.name.slice(short(g).length).replace(/^ · /, "") : "");
const inOrder = (g: Group) => { const s = stats(g).prs; return g.sort === "custom" ? s : [...s.filter((p) => p.state !== "open"), ...mergeOrder(s.filter((p) => p.state === "open"))]; };
const urls = (refs: string[]) => refs.map((r) => `- https://github.com/${r.replace("#", "/pull/")}`).join("\n");

// ------------------------------------------------------------------ state --

const isMine = (p: PR) => S.me.includes(p.author.login);
// Every check that ended badly was cancelled: nothing in the code failed.
const cancelled = (p: PR) => ciView(p).label === "Failing" && !p.ci.counts.fail && p.ci.counts.cancelled > 0;
const WORDS: Record<string, string> = { conflicts: "Fix conflicts", ready: "Merge it", review: "Wait for review", draft: "Finish the draft" };
const step = (p: PR) => {
  const s = nextStep(p);
  if (asked().includes(p)) return { ...s, key: "asked", tone: "serious", icon: "eye", label: "Review it", rank: 1 };
  if (s.key === "ci" && cancelled(p)) return { ...s, tone: "warning", icon: "refresh", label: "Re-run cancelled checks" };
  return { ...s, label: s.label === "Auto-merge on" ? s.label : (WORDS[s.key] ?? s.label).replace(/^Merge [\w.-]+#/, "Merge #") };
};
const yours = (p: PR) => (isMine(p) ? needsYou(p) : step(p).key === "asked");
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
// This page's address with some of its query changed; an empty value drops the key.
const here = (patch: Record<string, string>, path = location.pathname) => {
  const q = new URLSearchParams(path === location.pathname ? location.search : "");
  for (const [k, v] of Object.entries(patch)) v ? q.set(k, v) : q.delete(k);
  return path + (q.size ? `?${q}` : "");
};
const groupUrl = (g: Group, pr?: PR) => here(pr ? { pr: refOf(pr) } : {}, `/groups/${encodeURIComponent(g.id)}`);
const prUrl = (p: PR) => {
  const r = route();
  if (r.page === "prs" || (r.page === "groups" && r.id) || (!r.page && look() === "inbox")) return here({ pr: refOf(p) });
  const g = groupsOf(p)[0];
  return g ? groupUrl(g, p) : here({ pr: refOf(p) }, "/prs");
};
const go = (to: string, replace = false) => { history[replace ? "replaceState" : "pushState"](null, "", to); S.menu = ""; render(); if (route().q.get("who") === "all") fillAll(); };

// ----------------------------------------------------------------- pieces --

const tip = (t: string, label = true) => ` data-tip="${esc(t)}"${label ? ` aria-label="${esc(t.split("\n")[0])}"` : ""}`;
const help = (t: string) => `<button class="help"${tip(t)}>${icon("help")}</button>`;
const a = (href: string, body: string, cls = "", more = "") => `<a href="${esc(href)}" class="${cls}"${more}>${body}</a>`;
const out = (href: string, body: string, cls = "", more = "") => a(href, body, cls, ` target="_blank" rel="noreferrer"${more}`);
const title = (p: PR) => esc(p.title.replace(/\s*\(v[\d.]+\)$/, ""));
const chip = (p: PR) => { const s = step(p); return `<span class="step ${s.tone}"${tip(nextStep(p).key === "after" ? nextStep(p).label : s.label, false)}>${icon(s.icon)}<span>${esc(s.label)}</span></span>`; };
const who = (src: string | null, login: string, t = login, tone = "") => `<span class="ava ${tone}"${tip(t)}>${esc(login[0]?.toUpperCase())}${src ? `<img src="${esc(src)}" alt="" loading="lazy" />` : ""}</span>`;
const people = (p: PR) => {
  const m = new Map<string, string>();
  for (const r of p.review.reviews) m.set(r.login, who(r.avatar, r.login, `${r.login}: ${r.state.toLowerCase().replaceAll("_", " ")}`, r.state === "APPROVED" ? "good" : r.state === "CHANGES_REQUESTED" ? "critical" : ""));
  for (const r of p.review.requested) if (!m.has(r.name)) m.set(r.name, who(r.avatar, r.name, `${r.name}: asked`));
  return `<span class="avas">${[...m.values()].slice(0, 3).join("")}</span>`;
};
const mark = (v: { tone: string; icon: string; label: string }, t = v.label) => `<span class="mark ${v.tone}"${tip(t)}>${icon(v.icon)}</span>`;
const frees = (p: PR) => { const n = unblocks(p); return n ? `<span class="frees"${tip(`${plural(n, "PR")} can't merge until this one does`)}>${icon("layers")}${n}</span>` : ""; };
const act = (p: PR) => { const s = step(p), [label, path] = DO[s.key] ?? ["Open", ""]; return out(p.url + path, `${esc(label)}${icon("external")}`, `btn ${yours(p) ? "primary" : ""}`, tip(`Opens on GitHub`, false)); };
const bar = (g: Group) => { const s = stats(g), meant = g.prs.length - s.closed; return `<span class="bar"${tip(`${s.merged} of ${meant} merged`)}><i style="width:${s.progress * 100}%"></i></span><span class="num">${s.merged}/${meant}</span>`; };
const ref = (p: PR) => `<span class="ref">${esc(p.repo.split("/")[1])}#${p.number}</span>`;
const size = (p: PR) => `<span class="num add">+${p.additions.toLocaleString()}</span> <span class="num del">−${p.deletions.toLocaleString()}</span>`;
const menu = (key: string, face: string, body: string, cls = "btn") => `<div class="multi"><button class="${cls}" data-do="menu" data-text="${key}" aria-expanded="${S.menu === key}">${face}</button>${S.menu === key ? `<div class="menu">${body}</div>` : ""}</div>`;
const check = (on: boolean, label: string, attrs: string, lead = "", n = "") => `<button role="menuitemcheckbox" aria-checked="${on}" ${attrs}><span class="bcard">${on ? icon("check") : ""}</span>${lead}<span class="t">${esc(label)}</span>${n ? `<span class="num">${n}</span>` : ""}</button>`;
const empty = (i: string, t: string, body = "") => `<div class="empty">${icon(i)}<b>${t}</b>${body ? `<span>${body}</span>` : ""}</div>`;
const skeleton = (n = 9) => `<div class="skels" aria-label="Loading">${"<div class='skel'><i></i><b></b><i></i></div>".repeat(n)}</div>`;
const blocked = () => S.error || S.mode === "down" ? empty("conflict", "Can't reach the dashboard", `${esc(S.error || "The server isn't answering.")}<br><button class="btn primary" data-do="refresh">Try again</button>`) : !S.ready || S.mode === "loading" ? skeleton() : "";
const alerts = () => S.mode === "partial" ? `<div class="alert">${icon("conflict")}<span><b>2 repositories didn't load.</b> GitHub says the sign-in for one account expired. The rest is up to date.</span><button class="btn" data-do="refresh">Try again</button></div>` : "";

// ---------------------------------------------------------------- a group --

const joined = (prs: PR[], i: number) => i > 0 && dependencies(prs[i]).some((d) => sameRef(d.ref, refOf(prs[i - 1])));
const nextRef = (prs: PR[]) => prs.find((p) => p.state === "open" && !dependencies(p).some((d) => d.pr?.state === "open"));
// What a PR needs besides the one drawn right above it.
const also = (prs: PR[], i: number) => dependencies(prs[i]).filter((d) => d.pr?.state === "open" && !(joined(prs, i) && sameRef(d.ref, refOf(prs[i - 1]))));
const node = (p: PR) => `<span class="node ${p.state === "merged" ? "merged" : step(p).tone}">${icon(p.state === "open" ? step(p).icon : p.state)}</span>`;

const line = (g: Group) => {
  const prs = inOrder(g), first = nextRef(prs), mine = S.mode === "clear" ? undefined : prs.filter(yours).sort(byImpact)[0];
  return `<ol class="line">${prs.map((p, i) => `<li class="${joined(prs, i) ? "linked" : ""} ${p.state} ${S.drag === refOf(p) ? "drag" : ""}" data-ref="${esc(refOf(p))}">
    ${node(p)}${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}
    ${also(prs, i).length ? `<span class="after"${tip(`Merges after ${also(prs, i).map((d) => shortRef(d.ref, p.repo)).join(", ")}`)}>${icon("needs")}${esc(shortRef(also(prs, i)[0].ref, p.repo))}</span>` : ""}
    ${p === first && p !== mine ? `<span class="next">Next</span>` : ""}${ref(p)}${p === mine ? `<span class="step">${act(p)}</span>` : chip(p)}
    <button class="icon-btn drop" data-do="drop" data-id="${esc(g.id)}" data-text="${esc(refOf(p))}"${tip("Remove from this group  ⌫")}>${icon("x")}</button>
    <button class="icon-btn grip" data-do="grip" data-text="${esc(refOf(p))}"${tip("Drag to reorder, or press ↑ ↓")}>${icon("grip")}</button></li>`).join("")}</ol>`;
};
const orderSeg = (g: Group) => `<div class="seg" role="group" aria-label="Order">${[["merge", "Merge order"], ["custom", "Custom"]].map(([k, l]) => `<button data-do="order" data-id="${esc(g.id)}" data-text="${k}" class="${(g.sort === "custom" ? "custom" : "merge") === k ? "on" : ""}" aria-pressed="${(g.sort === "custom" ? "custom" : "merge") === k}">${l}</button>`).join("")}</div>`;
const groupTools = (g: Group) => `<button class="btn" data-do="copy" data-text="${esc(urls(inOrder(g).map(refOf)))}">${icon("link")}Copy URLs</button><button class="btn" data-do="add" data-id="${esc(g.id)}">${icon("plus")}Add PR</button>
  ${menu("group", icon("more"), `<button data-do="rename" data-id="${esc(g.id)}">${icon("edit")}Rename</button><button data-do="archive" data-id="${esc(g.id)}">${icon(g.archived ? "unarchive" : "archive")}${g.archived ? "Restore" : "Archive"}</button>`, "icon-btn")}`;

function groupPage(g: Group) {
  const s = stats(g);
  return `<div class="wide">${a("/groups", `${icon("back")}Groups`, "quiet back")}
    <header class="page-head"><div><h1>${esc(short(g))}</h1>${about(g) ? `<p>${esc(about(g))}</p>` : ""}</div><div class="tools">${bar(g)}${groupTools(g)}</div></header>
    <div class="bar-row">${orderSeg(g)}${help("Merge order puts what others depend on first. Custom keeps the order you drag.")}</div>${s.prs.length ? line(g) : empty("group", "No pull requests yet", `<button class="btn primary" data-do="add" data-id="${esc(g.id)}">${icon("plus")}Add PR</button>`)}
    ${g.description ? `<details class="about"><summary>${icon("chevron")}About this group</summary><p>${esc(g.description)}</p></details>` : ""}</div>`;
}

// ------------------------------------------------------- list and PR beside --

function row(p: PR, sel: boolean, cls = "") {
  const s = step(p);
  return a(prUrl(p), `${node(p)}<span class="two"><span class="t">${title(p)}</span><span class="under"><b class="tone ${s.tone}">${esc(s.label)}</b>${ref(p)}</span></span>${frees(p)}<span class="num when">${age(p.updatedAt)}</span>`, `item ${cls} ${p.state} ${sel ? "on" : ""}`, ` data-ref="${esc(refOf(p))}"${sel ? ' aria-current="true"' : ""}`);
}
const rel = (p: PR, d: PR, drop = false) => `<li>${node(d)}${a(prUrl(d), `<span class="t">${title(d)}</span>`, "name")}${ref(d)}${chip(d)}${drop ? `<button class="icon-btn" data-do="unlink" data-id="${esc(refOf(p))}" data-text="${esc(refOf(d))}"${tip("Remove this dependency")}>${icon("x")}</button>` : `<span class="icon-btn"></span>`}</li>`;

function detail(p: PR) {
  const s = step(p), c = ci(p), rv = reviewView(p), deps = dependencies(p), after = neededBy(p).map(find).filter((x): x is PR => !!x);
  const bad = p.ci.checks.filter((x) => ["fail", "pending", "cancelled"].includes(x.status)), run = S.running.filter((x) => x.repo && sameRef(x.repo, p.headRepo ?? p.repo) && x.branch === p.head);
  const wait = deps.filter((d) => d.pr?.state === "open"), n = unblocks(p);
  const why = s.key === "after" ? `Ready once ${wait.map((d) => shortRef(d.ref, p.repo)).join(" and ")} is in.` : s.key === "ready" ? `Approved and passing.${n ? ` ${plural(n, "PR")} ${n === 1 ? "is" : "are"} waiting on this.` : ""}`
    : s.key === "conflicts" ? `Clashes with ${p.base}.` : s.key === "request" ? "Needs a review and nobody has been asked." : s.key === "ci" || s.key === "running" ? ciText(p)
    : s.key === "threads" ? "Reviewers are waiting for an answer." : s.key === "asked" ? `${p.author.login} asked for your review.` : "";
  return `<article class="detail">
    <header><div class="crumb">${out(p.url, `${ref(p)}${icon("external")}`, "quiet")}${groupsOf(p).map((g) => a(groupUrl(g, p), `${icon("group")}<span class="t">${esc(short(g))}</span>`, "quiet") + `<button class="icon-btn in" data-do="drop" data-id="${esc(g.id)}" data-text="${esc(refOf(p))}"${tip(`Remove from ${short(g)}`)}>${icon("x")}</button>`).join("")}<span class="spacer"></span>
      <button class="icon-btn" data-do="copy" data-text="${esc(p.url)}"${tip("Copy link  c")}>${icon("link")}</button><button class="icon-btn" data-do="togroup" data-id="${esc(refOf(p))}"${tip("Add to a group  g")}>${icon("group")}</button>${a(here({ pr: "" }), icon("x"), "icon-btn", tip("Close  Esc"))}</div>
      <h1>${title(p)}</h1><div class="meta">${isMine(p) ? "" : `<span>${esc(p.author.login)}</span>`}${size(p)}<span>${plural(p.files, "file")}</span><span>updated ${ago(p.updatedAt)}</span></div></header>
    <section class="do">${node(p)}<div><b>${esc(s.label)}</b><span>${esc(why)}</span></div>${act(p)}</section>
    <section class="facts">
      ${out(`${p.url}/files`, `${mark(rv)}<b>${rv.label}</b><span class="sub">${people(p)}</span>`)}
      ${out(`${p.url}/checks`, `${mark(c)}<b>${c.label}</b><span class="sub">${ciText(p)}</span>`)}
      ${out(p.url, `${mark({ tone: p.threads.unresolved ? "serious" : "neutral", icon: "thread", label: "Threads" })}<b>${p.threads.unresolved ? `${plural(p.threads.unresolved, "open thread")}` : "No open threads"}</b><span class="sub">${plural(p.comments, "comment")}</span>`)}
      ${out(`${p.url}/commits`, `${mark({ tone: "neutral", icon: "branch", label: "Branch" })}<b class="mono">${esc(p.head)}</b><span class="sub mono">into ${esc(p.base)}</span>`)}
    </section>
    ${bad.length ? `<section><h2>Checks</h2><ul class="rows">${bad.map((x) => `<li>${mark({ tone: x.status === "fail" ? "critical" : "warning", icon: x.status === "fail" ? "x" : x.status === "pending" ? "clock" : "cancel", label: x.status })}${out(x.url ?? p.url, `<span class="t">${esc(x.name)}</span>`, "name")}<span class="ref">${x.status === "fail" ? "failed" : x.status === "pending" ? "running" : "cancelled"}</span></li>`).join("")}</ul></section>` : ""}
    <section><h2>Depends on ${help("This PR waits until these merge. Stacked branches are found automatically.")}<span class="spacer"></span><button class="btn small" data-do="depend" data-id="${esc(refOf(p))}">${icon("plus")}Add</button></h2>
      ${deps.length ? `<ul class="rows">${deps.map((d) => d.pr ? rel(p, d.pr, !d.stacked) : `<li><span class="ref">${esc(d.ref)}</span></li>`).join("")}</ul>` : `<p class="sub">Nothing. It can merge on its own.</p>`}</section>
    ${after.length ? `<section><h2>Needed by</h2><ul class="rows">${after.map((x) => rel(p, x)).join("")}</ul></section>` : ""}
    ${run.length ? `<section><h2>Running on this Mac</h2><ul class="rows">${run.map((x) => { const up = x.state === "running"; return `<li>${mark({ tone: up ? "good" : "neutral", icon: up ? "dot" : "minus", label: x.state })}${up ? out(x.url, `<span class="t">${esc(x.name)}</span>`, "name") : `<span class="name"><span class="t">${esc(x.name)}</span></span>`}<span class="ref">${esc(x.kind)}, ${esc(x.state)}${x.behind ? `, ${plural(x.behind, "commit")} behind` : ""}</span><button class="btn small" data-do="soon" data-text="${up ? "Stop" : "Start"} ${esc(x.name)}">${up ? "Stop" : "Start"}</button></li>`; }).join("")}</ul></section>` : ""}
  </article>`;
}
const beside = (head: string, prs: PR[], sel: PR, chain = false) => `<div class="split"><div class="pane"><div class="pane-head">${head}</div><div class="${chain ? "chain" : ""}">${prs.map((p, i) => row(p, p === sel, chain && joined(prs, i) ? "linked" : "")).join("")}</div></div><div class="right">${detail(sel)}</div></div>`;

// ------------------------------------------------------------------ table --

const VIEWS: [string, string, (p: PR) => boolean][] = [
  ["", "All", () => true], ["you", "Needs you", yours], ["ready", "Ready", (p) => step(p).key === "ready"], ["waiting", "Waiting", (p) => WAITING.includes(step(p).key)], ["drafts", "Drafts", (p) => p.draft],
];
const COLS: [string, string, (x: PR, y: PR) => number][] = [
  ["title", "Pull request", (x, y) => x.title.localeCompare(y.title)], ["attention", "Next step", byNeed], ["review", "Review", (x, y) => reviewView(x).label.localeCompare(reviewView(y).label)],
  ["ci", "CI", (x, y) => ci(x).label.localeCompare(ci(y).label)], ["group", "Group", (x, y) => (groupsOf(x)[0]?.name ?? "~").localeCompare(groupsOf(y)[0]?.name ?? "~")], ["size", "Size", (x, y) => y.additions + y.deletions - x.additions - x.deletions], ["updated", "Updated", (x, y) => y.updatedAt.localeCompare(x.updatedAt)],
];
const list = (k: string) => (route().q.get(k) ?? "").split(",").filter(Boolean);
const FILTERS: [string, string, (p: PR) => string[]][] = [["repo", "Repository", (p) => [p.repo]], ["in", "Group", (p) => groupsOf(p).map((g) => g.id)], ["by", "Author", (p) => [p.author.login]]];
const picks = (key: string, label: string, f: (p: PR) => string[], base: PR[]) => {
  const on = list(key), n = new Map<string, number>(), pic = new Map(base.map((p) => [p.author.login, p.author.avatar]));
  base.forEach((p) => f(p).forEach((k) => n.set(k, (n.get(k) ?? 0) + 1)));
  const name = (k: string) => (key === "repo" ? k.split("/")[1] : key === "in" ? short(S.groups.find((g) => g.id === k)!) : k);
  const lead = (k: string) => (key === "by" ? who(pic.get(k) ?? null, k) : icon(key === "repo" ? "repo" : "group"));
  return menu(key, `${label}${on.length ? `<span class="num">${on.length}</span>` : ""}${icon("down")}`, `${[...n].sort((x, y) => y[1] - x[1]).map(([k, c]) => check(on.includes(k), name(k), `data-do="filter" data-key="${key}" data-text="${esc(k)}"`, lead(k), String(c))).join("") || `<p class="sub">Nothing to filter</p>`}${on.length ? `<hr><button data-do="clear" data-key="${key}">${icon("x")}Clear</button>` : ""}`, `btn ${on.length ? "set" : ""}`);
};
const base = () => (route().q.get("who") === "all" ? everyone() : [...own(), ...asked()]);
const rows = () => {
  const v = VIEWS.find((x) => x[0] === (route().q.get("view") ?? "")) ?? VIEWS[0], q = (route().q.get("q") ?? "").toLowerCase(), cmp = COLS.find((c) => c[0] === S.sort)![2];
  return base().filter(v[2]).filter((p) => FILTERS.every(([k, , f]) => !list(k).length || f(p).some((x) => list(k).includes(x))) && (!q || `${p.title} ${refOf(p)} ${p.head} ${p.author.login}`.toLowerCase().includes(q))).sort((x, y) => S.dir * cmp(x, y));
};
function table(prs: PR[]) {
  const all = route().q.get("who") === "all", on = prs.length > 0 && prs.every((p) => S.picked.has(refOf(p)));
  if (all && !S.allLoaded) return skeleton();
  if (!prs.length) return empty("check", "Nothing here", list("repo").length + list("in").length + list("by").length || route().q.get("q") ? `<button class="btn" data-do="clearall">Clear filters</button>` : "");
  return `<table role="grid" aria-multiselectable="true"><thead><tr><th class="ck"><input type="checkbox" data-do="pickall" aria-label="Select all" ${on ? "checked" : ""}></th>${COLS.map(([k, l]) => `<th class="c-${k}" aria-sort="${S.sort === k ? (S.dir > 0 ? "ascending" : "descending") : "none"}"><button data-do="sort" data-text="${k}">${l}${S.sort === k ? icon("down", S.dir > 0 ? "" : "flip") : ""}</button></th>`).join("")}</tr></thead><tbody>${prs.map((p) => {
    const g = groupsOf(p)[0], c = ci(p), rv = reviewView(p), k = esc(refOf(p)), n = p.ci.counts;
    return `<tr data-ref="${k}" tabindex="${(S.cursor ? S.cursor === refOf(p) : p === prs[0]) ? 0 : -1}" aria-selected="${S.picked.has(refOf(p))}" class="${S.picked.has(refOf(p)) ? "on" : ""}"><td class="ck"><input type="checkbox" data-do="pick" data-text="${k}" aria-label="Select ${k}" ${S.picked.has(refOf(p)) ? "checked" : ""}></td>
      <td class="c-title"><div>${isMine(p) ? "" : who(p.author.avatar, p.author.login)}${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}${ref(p)}</div></td><td class="c-attention"><div>${chip(p)}${frees(p)}</div></td><td class="c-review"><div>${mark(rv)}${people(p)}</div></td><td class="c-ci"><div>${mark(c, `${c.label}: ${ciText(p)}`)}${p.ci.total ? `<span class="num">${p.ci.total - n.skip}/${p.ci.total}</span>` : ""}</div></td>
      <td class="c-group">${g ? a(groupUrl(g), `<span class="t">${esc(short(g))}</span>`, "quiet") : ""}</td><td class="c-size">${size(p)}</td><td class="num c-updated">${age(p.updatedAt)}</td></tr>`;
  }).join("")}</tbody></table>`;
}
const seg = (k: string, opts: [string, string][]) => `<div class="seg">${opts.map(([v, l]) => a(here({ [k]: v }), l, (route().q.get(k) ?? "") === v ? "on" : "")).join("")}</div>`;
function prsPage(sel?: PR) {
  const prs = rows(), v = route().q.get("view") ?? "";
  if (sel) return beside(`<h1>${VIEWS.find((x) => x[0] === v)?.[1] === "All" ? "Pull requests" : VIEWS.find((x) => x[0] === v)?.[1]}</h1><span class="num">${prs.length}</span><span class="spacer"></span>${a(here({ pr: "" }), `${icon("back")}Table`, "btn small", tip("Back to the table  Esc", false))}`, prs, sel);
  return `<div class="wide"><div class="bar-row"><div class="tabs">${VIEWS.map(([k, l, f]) => a(here({ view: k }), `${l}<span class="num">${base().filter(f).length}</span>`, k === v ? "on" : "")).join("")}</div></div>
    <div class="bar-row">${seg("who", [["", "Mine"], ["all", "Everyone"]])}${FILTERS.filter(([k]) => k !== "by" || route().q.get("who") === "all").map(([k, l, f]) => picks(k, l, f, base())).join("")}<span class="spacer"></span><label class="search">${icon("search")}<input id="q" type="search" placeholder="Filter" value="${esc(route().q.get("q") ?? "")}" aria-label="Filter pull requests"><kbd>/</kbd></label><button class="icon-btn" data-do="keys"${tip("↑ ↓  move\nSpace  select\nShift ↑ ↓  select more\n↵  open\n?  all shortcuts")}>${icon("terminal")}</button></div>${table(prs)}</div>`;
}

// --------------------------------------------------------- overview, others --

// The overview: one thing to do now and what it frees, then the rest by kind of work.
// Four takes on the overview, picked in the mockup bar.
const LOOKS: [string, string][] = [["list", "List"], ["bento", "Bento"], ["sections", "Sections"], ["inbox", "Inbox"]];
const look = () => saved("look", "list");
const overview = () => ({ bento: bentoPage, sections: sectionsPage, inbox: inboxPage }[look()] ?? listPage)();
const todoList = () => (S.mode === "clear" ? [] : [...own().filter(needsYou), ...asked()].sort(byImpact));
const waitList = () => own().filter((p) => WAITING.includes(step(p).key));
const recent = (days: number) => (S.mergedPrs ?? []).filter((p) => Date.now() - +new Date(p.mergedAt!) < days * 864e5).sort((x, y) => y.mergedAt!.localeCompare(x.mergedAt!));
// What a PR frees once merged, in merge order.
const freedBy = (p: PR) => mergeOrder([...dependents(refOf(p))].map(find).filter((x): x is PR => x?.state === "open"));
const chainlet = (prs: PR[]) => `<div class="chainlet">${prs.map((p, i) => a(prUrl(p), icon(step(p).icon), `dot ${step(p).tone} ${joined(prs, i) ? "linked" : ""}`, tip(`#${p.number} ${p.title}\n${step(p).label}`))).join("")}</div>`;
function spark(days = 28, h = 30) {
  const by = new Map<string, number>(), now = Date.now();
  for (const p of S.mergedPrs ?? []) { const d = new Date(p.mergedAt!).toLocaleDateString("en-CA"); by.set(d, (by.get(d) ?? 0) + 1); }
  const n = Array.from({ length: days }, (_, i) => by.get(new Date(now - (days - 1 - i) * 864e5).toLocaleDateString("en-CA")) ?? 0), max = Math.max(1, ...n);
  return `<span class="spark" aria-hidden="true">${n.map((v, i) => `<i style="height:${v ? Math.max(3, (v / max) * h) : 1}px" class="${v ? "" : "zero"}"${tip(`${new Date(now - (days - 1 - i) * 864e5).toLocaleDateString(undefined, { day: "numeric", month: "short" })}: ${v || "none"}`, false)}></i>`).join("")}</span>`;
}
// Things that happened, from what GitHub already told us: reviews, merges, new PRs.
function activity(limit: number) {
  const ev: { at: string; html: string; p: PR }[] = [], week = Date.now() - 7 * 864e5;
  for (const p of [...own(), ...asked()]) {
    for (const v of p.review.reviews) if (v.at && +new Date(v.at) > week && !S.me.includes(v.login)) ev.push({ at: v.at, p, html: `${who(v.avatar, v.login)}<span><b>${esc(v.login)}</b> ${v.state === "APPROVED" ? "approved" : v.state === "CHANGES_REQUESTED" ? "asked for changes on" : "commented on"}` });
    if (+new Date(p.createdAt) > week && isMine(p)) ev.push({ at: p.createdAt, p, html: `<span class="mark neutral">${icon("open")}</span><span>You opened` });
  }
  for (const p of recent(7)) ev.push({ at: p.mergedAt!, p, html: `<span class="mark merged">${icon("merged")}</span><span>Merged` });
  return ev.sort((x, y) => y.at.localeCompare(x.at)).slice(0, limit).map((e) => `<li data-ref="${esc(refOf(e.p))}">${e.html} ${a(e.p.state === "open" ? prUrl(e.p) : e.p.url, `<span class="t">${title(e.p)}</span>`, "name", e.p.state === "open" ? "" : ' target="_blank" rel="noreferrer"')}</span><span class="num when">${age(e.at)}</span></li>`).join("") || `<li class="sub">Quiet week</li>`;
}
const greet = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };

// Bento: a few numbers, then cards of different weight.
function bentoPage() {
  const todo = todoList(), [now] = todo, still = waitList(), ready = own().filter((p) => step(p).key === "ready").length, m = S.mergedPrs ? recent(28).length : "…";
  const tile = (to: string, n: number | string, l: string, i: string, tone: string, extra = "") => a(to, `<span class="tl"><span class="mark ${tone}">${icon(i)}</span>${l}</span><b>${n}</b>${extra}`, "tile");
  const groups = active().map((g) => { const nx = stats(g).prs.filter(yours).sort(byImpact)[0]; return `<li>${a(groupUrl(g), `<span class="t">${esc(short(g))}</span>`, "name")}${nx ? `<span class="tone ${step(nx).tone}">${esc(step(nx).label)}</span>` : `<span class="sub">${esc(stats(g).status.label)}</span>`}${bar(g)}</li>`; }).join("");
  return `<div class="ov bento"><header><h1>${greet()}</h1><p class="sub">${new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p></header>
    <div class="tiles">${tile(here({ view: "you" }, "/prs"), todo.length, "Need you", "bolt", todo.length ? "serious" : "neutral")}${tile(here({ view: "ready" }, "/prs"), ready, "Ready to merge", "check", "good")}${tile(here({ view: "waiting" }, "/prs"), still.length, "Waiting on others", "hourglass", "warning")}${tile("/prs", m, "Merged in 4 weeks", "merged", "merged", spark())}</div>
    <div class="cards">
      <section class="bcard upnext">${now ? `<h2>Next up</h2><div class="top-line">${node(now)}<div><h3>${a(prUrl(now), title(now))}</h3><p>${ref(now)}${groupsOf(now)[0] ? `<span>${esc(short(groupsOf(now)[0]))}</span>` : ""}</p></div>${act(now)}</div>${freedBy(now).length ? `<div class="frees-line"><span>Unblocks ${freedBy(now).length}</span>${chainlet(freedBy(now))}</div>` : ""}` : `<h2>Next up</h2><p class="calm-line">${icon("check")}Nothing needs you</p>`}</section>
      <section class="bcard"><h2>${a("/groups", "Groups", "quiet")}</h2><ul class="glist">${groups || `<li class="sub">No groups</li>`}</ul></section>
      <section class="bcard"><h2>${a(here({ view: "you" }, "/prs"), "To do", "quiet")}<span class="num">${Math.max(0, todo.length - 1)}</span></h2><ul class="tlist">${todo.slice(1, 9).map((p) => `<li data-ref="${esc(refOf(p))}">${node(p)}${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}<span class="tone ${step(p).tone}">${esc(step(p).label)}</span></li>`).join("")}</ul>${todo.length > 9 ? a(here({ view: "you" }, "/prs"), `${todo.length - 9} more`, "quiet more") : ""}</section>
      <section class="bcard"><h2>This week</h2><ul class="feed">${activity(8)}</ul></section>
    </div></div>`;
}

// Sections: every PR in the section for what it is waiting on, like a mail inbox.
const SECTIONS: [string, string, (p: PR) => boolean][] = [
  ["fix", "Needs a fix", (p) => isMine(p) && ["conflicts", "ci", "changes", "threads", "behind"].includes(step(p).key)],
  ["asked", "Reviews asked of you", (p) => step(p).key === "asked"],
  ["ready", "Ready to merge", (p) => step(p).key === "ready"],
  ["request", "Needs a reviewer", (p) => step(p).key === "request"],
  ["review", "Waiting for reviewers", (p) => step(p).key === "review"],
  ["other", "Waiting on CI or another PR", (p) => ["running", "after", "blocked", "checking", "loading"].includes(step(p).key)],
  ["draft", "Drafts", (p) => p.draft],
];
const closed = () => new Set(saved("closed", "draft").split(",").filter(Boolean));
function sectionsPage() {
  const all = [...own(), ...asked()], shut = closed(), merged = recent(14);
  const sets = SECTIONS.map(([k, l, f]) => [k, l, all.filter(f).sort(byImpact)] as const);
  const rowOf = (p: PR) => { const c = ci(p), rv = reviewView(p); return `<tr data-ref="${esc(refOf(p))}"><td class="s-t"><div>${node(p)}<span class="two">${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}<span class="under">${ref(p)}${groupsOf(p)[0] ? `<span class="sub">${esc(short(groupsOf(p)[0]))}</span>` : ""}</span></span>${frees(p)}</div></td><td class="s-step"><span class="tone ${step(p).tone}">${esc(step(p).label)}</span></td><td class="s-rv"><div>${mark(rv)}${people(p)}</div></td><td class="s-ci">${mark(c, `${c.label}: ${ciText(p)}`)}</td><td class="s-size">${size(p)}</td><td class="num s-when">${age(p.updatedAt)}</td></tr>`; };
  const sec = (k: string, l: string, n: number, body: string) => `<section class="sec ${shut.has(k) || !n ? "shut" : ""}" id="s-${k}"><button class="sec-bar" data-do="fold" data-text="${k}" aria-expanded="${!shut.has(k) && !!n}" ${n ? "" : "disabled"}>${icon("chevron")}<span class="num">${n}</span>${l}</button>${!shut.has(k) && n ? body : ""}</section>`;
  return `<div class="ov sections"><nav class="rail" aria-label="Sections">${sets.map(([k, l, prs]) => `<a href="#s-${k}" class="${prs.length ? "" : "zero"}" data-hard>${l}<span class="num">${prs.length}</span></a>`).join("")}<a href="#s-merged" class="${merged.length ? "" : "zero"}" data-hard>Merged in 2 weeks<span class="num">${merged.length}</span></a></nav>
    <div class="secs">${sets.map(([k, l, prs]) => sec(k, l, prs.length, `<table><tbody>${prs.map(rowOf).join("")}</tbody></table>`)).join("")}
    ${sec("merged", "Merged in 2 weeks", merged.length, `<table class="done"><tbody>${merged.map((p) => `<tr><td class="s-t"><div><span class="node merged">${icon("merged")}</span><span class="two">${out(p.url, `<span class="t">${title(p)}</span>`, "name")}<span class="under">${ref(p)}</span></span></div></td><td class="num s-when">${age(p.mergedAt!)}</td></tr>`).join("")}</tbody></table>`)}</div></div>`;
}

// Inbox: the queue on the left, the chosen PR beside it.
function inboxPage() {
  const todo = todoList(), still = waitList(), q = route().q.get("pr"), sel = (q && find(q)) || todo[0] || still[0];
  if (!sel) return listPage();
  const head = (l: string, n: number) => `<div class="qhead">${l}<span class="num">${n}</span></div>`;
  return `<div class="split inbox ${q ? "" : "none-picked"}"><div class="pane">${head("Needs you", todo.length)}${todo.map((p) => row(p, p === sel)).join("")}${still.length ? head("Waiting", still.length) + still.map((p) => row(p, p === sel)).join("") : ""}</div><div class="right">${detail(sel)}</div></div>`;
}

const KINDS: Record<string, string> = { ready: "Merge", conflicts: "Fix conflicts", ci: "Fix CI", changes: "Make changes", threads: "Answer threads", asked: "Review", request: "Ask for a review", behind: "Update branch", draft: "Finish drafts" };
const ON: Record<string, string> = { after: "on another PR", review: "on a review", running: "on CI", blocked: "on a rule", checking: "on GitHub" };
function listPage() {
  const todo = S.mode === "clear" ? [] : [...own().filter(needsYou), ...asked()].sort(byImpact), [now, ...rest] = todo, still = own().filter((p) => WAITING.includes(step(p).key)), g = now && groupsOf(now)[0];
  const held = now ? new Set(dependents(refOf(now))) : new Set<string>(), freed = mergeOrder([...held].map(find).filter((p): p is PR => p?.state === "open"));
  // Ready ones first: they take one click.
  const kinds = new Map<string, PR[]>(rest.some((p) => step(p).key === "ready") ? [["ready", []]] : []); for (const p of rest) kinds.set(step(p).key, [...(kinds.get(step(p).key) ?? []), p]);
  const waits = Object.entries(ON).map(([k, l]) => [still.filter((p) => step(p).key === k).length, l] as const).filter((x) => x[0]);
  const month = S.mergedPrs?.filter((p) => Date.now() - +new Date(p.mergedAt!) < 28 * 864e5).length;
  // The number is what tells two rows of the same kind apart.
  const note = (p: PR) => { const k = step(p).key; return k === "threads" ? `${p.threads.unresolved} open` : k === "ci" ? `${p.ci.counts.fail || p.ci.counts.cancelled} ${p.ci.counts.fail ? "failed" : "cancelled"}` : ""; };
  return `<div class="ov home"><header><h1>${todo.length ? `${plural(todo.length, "pull request")} ${todo.length === 1 ? "needs" : "need"} you` : "Nothing needs you"}</h1><p>${month === undefined ? "" : `${month} merged in 4 weeks`}</p></header>
    ${now ? `<section class="now" data-ref="${esc(refOf(now))}"><div class="top-line">${node(now)}<div><h2>${a(prUrl(now), title(now))}</h2><p>${ref(now)}${g ? a(groupUrl(g), esc(short(g)), "quiet") : ""}${note(now) ? `<span>${note(now)}</span>` : ""}</p></div>${act(now)}</div>
      ${freed.length ? `<div class="frees-line"><span>Unblocks ${freed.length}</span><div class="chainlet">${freed.map((p, i) => a(prUrl(p), icon(step(p).icon), `dot ${step(p).tone} ${joined(freed, i) ? "linked" : ""}`, tip(`#${p.number} ${p.title}\n${step(p).label}`))).join("")}</div></div>` : ""}</section>` : ""}
    ${[...kinds].map(([k, prs]) => `<section class="kind"><h2><span class="tone ${step(prs[0]).tone}">${icon(step(prs[0]).icon)}</span>${KINDS[k] ?? step(prs[0]).label}</h2><ul>${prs.map((p) => `<li data-ref="${esc(refOf(p))}">${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}${note(p) ? `<span class="note">${note(p)}</span>` : ""}${frees(p)}${ref(p)}${out(p.url + (DO[k]?.[1] ?? ""), icon("external"), "icon-btn", tip(`${DO[k]?.[0] ?? "Open"} on GitHub`))}</li>`).join("")}</ul></section>`).join("")}
    ${waits.length ? `<section class="kind quiet-kind"><h2><span class="tone neutral">${icon("hourglass")}</span>Waiting</h2><ul><li>${a(here({ view: "waiting" }, "/prs"), `<span class="t">${waits.map(([n, l]) => `${n} ${l}`).join(", ")}</span>`, "name")}</li></ul></section>` : ""}</div>`;
}
function groupsPage() {
  const tr = (g: Group) => { const s = stats(g), n = g.archived || S.mode === "clear" ? undefined : s.prs.filter(yours).sort(byImpact)[0]; return `<tr data-href="${esc(groupUrl(g))}"><td class="g-name">${a(groupUrl(g), `<span class="t">${esc(short(g))}</span>`, "name")}<span class="t sub">${esc(about(g))}</span></td><td class="g-status">${g.archived ? "" : `<span class="step ${s.status.tone}">${icon(s.status.icon)}<span>${esc(s.status.label)}</span></span>`}</td><td class="g-next">${n ? a(groupUrl(g, n), `<span class="tone ${step(n).tone}">${esc(step(n).label)}</span>${ref(n)}`, "quiet") : ""}</td><td class="prog">${g.archived ? `<span class="num">${plural(g.prs.length, "PR")}</span>` : bar(g)}</td><td class="num g-when">${ago(g.updatedAt)}</td></tr>`; };
  const old = S.groups.filter((g) => g.archived);
  return `<div class="wide"><header class="page-head"><div><h1>Groups ${help("Pull requests made for one change, often across repositories.")}</h1></div><button class="btn primary" data-do="newgroup">${icon("plus")}New group</button></header>
    <table class="g"><thead><tr><th class="g-name">Group</th><th class="g-status">Status</th><th class="g-next">Next</th><th class="prog">Merged</th><th class="g-when">Updated</th></tr></thead><tbody>${active().map(tr).join("")}</tbody></table>
    ${old.length ? `<button class="sec-head" data-do="archived" aria-expanded="${S.archived}">${icon("chevron", S.archived ? "turn" : "")}Archived<span class="num">${old.length}</span></button>${S.archived ? `<table class="g old"><tbody>${old.map(tr).join("")}</tbody></table>` : ""}` : ""}</div>`;
}
const reposPage = () => `<div class="wide"><header class="page-head"><div><h1>Repositories</h1></div><button class="btn primary" data-do="soon" data-text="Add repositories">${icon("plus")}Add</button></header><table class="g"><thead><tr><th>Repository</th><th>Your open PRs</th><th>All open PRs</th><th>Account</th></tr></thead><tbody>${S.tracked.map((t) => { const to = here({ repo: t.repo, who: "all" }, "/prs"); return `<tr data-href="${esc(to)}"><td>${a(to, `<span class="t">${esc(t.repo)}</span>`, "name")}</td><td class="num">${own().filter((p) => sameRef(p.repo, t.repo)).length}</td><td class="num">${S.allLoaded ? everyone().filter((p) => sameRef(p.repo, t.repo)).length : "…"}</td><td class="ref">${esc(t.account)}</td></tr>`; }).join("")}</tbody></table></div>`;

// ------------------------------------------------------------------ shell --

const MODES: [Mode, string][] = [["live", "Your data"], ["loading", "Loading"], ["partial", "One account failing"], ["down", "Offline"], ["clear", "Nothing to do"]];
const theme = () => saved("theme", "system");
const paint = () => document.documentElement.classList.toggle("dark", theme() === "dark" || (theme() === "system" && matchMedia("(prefers-color-scheme: dark)").matches));
const NAV: [string, string, string][] = [["", "home", "Overview"], ["prs", "open", "Pull requests"], ["groups", "group", "Groups"], ["repos", "repo", "Repositories"]];
const ROWS = ".pane .item, tbody tr[data-ref], .line li, .ov [data-ref]";
function render() {
  const r = route(), rowed = !!document.activeElement?.closest("tbody"), was = document.activeElement?.id, focus = (document.activeElement as HTMLElement)?.dataset?.do === "grip" ? (document.activeElement as HTMLElement).dataset.text : "", sel = find(r.q.get("pr") ?? ""), g = S.groups.find((x) => x.id === r.id), scroll = $(".pane")?.scrollTop ?? 0, rscroll = $(".right")?.scrollTop ?? 0, key = `${r.page}/${r.id}`, prKey = r.q.get("pr") ?? "";
  if (S.ready && r.page === "groups" && r.id && !g) { history.replaceState(null, "", "/groups"); return render(); }
  const app = $("#app"), same = app.dataset.key === key, n = own().filter(needsYou).length + asked().length;
  const page = blocked() || (r.page === "prs" ? prsPage(sel) : r.page === "repos" ? reposPage() : r.page === "groups" && g ? (sel ? beside(`${a(groupUrl(g), icon("back"), "icon-btn", tip("The whole group  Esc"))}<h1 class="t">${esc(short(g))}</h1><span class="spacer"></span>${bar(g)}<button class="icon-btn" data-do="copy" data-text="${esc(urls(inOrder(g).map(refOf)))}"${tip("Copy URLs")}>${icon("link")}</button>`, inOrder(g), sel, true) : groupPage(g)) : r.page === "groups" ? groupsPage() : overview());
  app.innerHTML = `<header class="top"><a class="logo" href="/"${tip("Overview")}>${icon("open")}</a><nav class="seg" aria-label="Main">${NAV.map(([p, i, l]) => a(`/${p}`, `${icon(i)}<span class="lbl">${l}</span>${p === "prs" && n ? `<em>${n}</em>` : ""}`, r.page === p ? "on" : "", r.page === p ? ' aria-current="page"' : "")).join("")}</nav><span class="spacer"></span>
      <button id="status" data-do="refresh"></button><button class="btn" data-do="palette">${icon("search")}<span class="lbl">Go to</span><kbd>⌘K</kbd></button>
      ${menu("settings", `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h6M12 5h2M2 11h2M8 11h6"/><circle cx="10" cy="5" r="1.9"/><circle cx="6" cy="11" r="1.9"/></svg>`, `<h3>Show</h3>${check(S.drafts, "Drafts", 'data-do="show" data-text="drafts"')}${check(S.bots, "Bots", 'data-do="show" data-text="bots"')}<hr><h3>Theme</h3><div class="seg">${["light", "dark", "system"].map((t) => `<button data-do="theme" data-text="${t}" class="${theme() === t ? "on" : ""}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div><hr><button data-do="keys">${icon("terminal")}Keyboard shortcuts<kbd>?</kbd></button><button data-do="refresh">${icon("refresh")}Update now<kbd>r</kbd></button>${S.at ? `<p class="sub">Updated ${ago(S.at)}</p>` : ""}`, "icon-btn").replace('aria-expanded', `${tip("Display")} aria-expanded`)}</header>
    <main>${alerts()}${page}</main>${S.picked.size ? `<div class="bulk" role="toolbar" aria-label="Selected"><b>${S.picked.size} selected</b><button class="btn" data-do="copy" data-text="${esc(urls([...S.picked]))}">${icon("link")}Copy URLs</button><button class="btn" data-do="togroup">${icon("group")}Add to group</button>${shared().slice(0, 1).map((g) => `<button class="btn" data-do="drop" data-id="${esc(g.id)}" data-text="${esc([...S.picked].join(" "))}">${icon("x")}Remove from ${esc(short(g))}</button>`).join("")}<button class="icon-btn" data-do="unpick"${tip("Clear  Esc")}>${icon("x")}</button></div>` : ""}`;
  status();
  document.body.classList.toggle("has-pr", !!$(".split"));
  if (same) { if ($(".pane")) $(".pane").scrollTop = scroll; if ($(".right") && app.dataset.pr === prKey) $(".right").scrollTop = rscroll; }
  else { scrollTo(0, 0); S.cursor = ""; }
  if (sel && app.dataset.pr !== prKey) $(".item.on")?.scrollIntoView({ block: "nearest" });
  app.dataset.key = key; app.dataset.pr = prKey;
  $("#mock").innerHTML = `<b>Mockup</b>${r.page ? "" : `<span class="seg">${LOOKS.map(([k, l]) => `<button data-do="look" data-text="${k}" class="${look() === k ? "on" : ""}">${l}</button>`).join("")}</span>`}<select id="mode" aria-label="State to show">${MODES.map(([m, l]) => `<option value="${m}">${l}</option>`).join("")}</select><span class="sub">Changes stay in this tab</span><a class="quiet" href="/a" data-hard>Round one</a>`;
  $<HTMLSelectElement>("#mode").value = S.mode;
  if (S.cursor) { const c = $$(ROWS).find((x) => x.dataset.ref === S.cursor); c ? c.classList.add("cursor") : (S.cursor = ""); if (c && rowed && c.tagName === "TR") c.focus({ preventScroll: true }); }
  if (was === "q") { const q = $<HTMLInputElement>("#q"); q?.focus(); q?.setSelectionRange(q.value.length, q.value.length); }
  if (focus) $$(".grip").find((x) => x.dataset.text === focus)?.focus();
  document.title = `${n ? `(${n}) ` : ""}${sel ? `${shortRef(refOf(sel))}` : g ? short(g) : NAV.find((x) => x[0] === r.page)?.[2] ?? "Overview"} · PR dashboard`;
}
function toast(text: string, undo?: () => void) {
  const t = document.createElement("div");
  t.textContent = text;
  if (undo) { const b = Object.assign(document.createElement("button"), { textContent: "Undo", className: "undo" }); b.onclick = () => { undo(); t.remove(); }; t.append(b); }
  $("#toasts").append(t); setTimeout(() => t.remove(), undo ? 7000 : 3200);
}
// Every change can be taken back: keep the groups and links as they were.
function change(text: string, fn: () => void) {
  const before = structuredClone({ groups: S.groups, needs: S.needs });
  fn(); relink(); render();
  toast(text, () => { Object.assign(S, before); relink(); render(); });
}

// ---------------------------------------------------------------- palette --

type Hit = { l: string; s: string; i: string; h: string; run: () => void };
let hit = 0, source: () => Hit[] = () => [], typed: ((q: string) => Hit | undefined) | undefined;
const prHits = (prs: PR[], run: (p: PR) => void): Hit[] => prs.map((p) => ({ l: title(p), s: ref(p), i: step(p).icon, h: `${p.title} ${refOf(p)} ${p.head}`, run: () => run(p) }));
const groupHits = (run: (g: Group) => void): Hit[] => active().map((g) => ({ l: esc(short(g)), s: `<span class="ref">Group</span>`, i: "group", h: g.name, run: () => run(g) }));
const hits = () => {
  const q = $<HTMLInputElement>("#pq").value.trim(), words = q.toLowerCase().split(/\s+/), found = source().filter((x) => words.every((w) => x.h.toLowerCase().includes(w))).slice(0, 9), own = q && typed?.(q);
  return own ? [...found, own] : found;
};
function ask(placeholder: string, from: () => Hit[], make?: typeof typed) {
  source = from; typed = make; hit = 0; S.menu = "";
  const d = $<HTMLDialogElement>("#palette");
  d.innerHTML = `<label>${icon("search")}<input id="pq" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off"></label><div id="hits"></div>`;
  if (!d.open) d.showModal();
  $("#pq").focus(); draw();
}
const draw = () => { $("#hits").innerHTML = hits().map((h, i) => `<button data-do="hit" data-text="${i}" class="${i === hit ? "on" : ""}">${icon(h.i)}<span class="t">${h.l}</span>${h.s}</button>`).join("") || empty("search", "No match"); };
const choose = (i: number) => { const h = hits()[i]; if (h) { $<HTMLDialogElement>("#palette").close(); h.run(); } };
const goTo = () => ask("Go to a pull request, group or page", () => [...NAV.map(([p, i, l]) => ({ l, s: "", i, h: l, run: () => go(`/${p}`) })), ...groupHits((g) => go(groupUrl(g))), ...prHits([...own(), ...everyone().filter((p) => !isMine(p))], (p) => go(prUrl(p)))]);
const newId = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
const makeGroup = (name: string, prs: string[]): Group => ({ id: newId(name), name, description: "", prs, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), archived: false });
const toGroup = (refs: string[]) => ask("Add to a group, or type a new name", () => groupHits((g) => change(`Added to ${short(g)}`, () => { g = S.groups.find((x) => x.id === g.id)!; g.prs = [...new Set([...g.prs, ...refs])]; S.picked.clear(); })),
  (q) => ({ l: `New group “${esc(q)}”`, s: "", i: "plus", h: q, run: () => change(`Created ${q}`, () => { S.groups = [makeGroup(q, refs), ...S.groups]; S.picked.clear(); }) }));

function drop(id: string, refs: string[]) {
  const g = S.groups.find((x) => x.id === id)!, r = route(), gone = refs.some((x) => sameRef(x, r.q.get("pr") ?? ""));
  change(`Removed ${refs.length > 1 ? plural(refs.length, "PR") : shortRef(refs[0])} from ${short(g)}`, () => { const x = S.groups.find((y) => y.id === id)!; x.prs = x.prs.filter((p) => !refs.some((q) => sameRef(p, q))); S.picked.clear(); });
  if (gone && r.page === "groups") go(here({ pr: "" }));
}
// The groups every selected PR is in.
const shared = () => active().filter((g) => S.picked.size && [...S.picked].every((r) => g.prs.some((x) => sameRef(x, r))));
const DOES: Record<string, (el: HTMLElement) => void> = {
  refresh: () => { S.mode = "live"; S.menu = ""; S.warn = ""; if (S.error) { S.error = ""; S.ready = false; } render(); load(true); },
  copy: (el) => navigator.clipboard.writeText(el.dataset.text!).then(() => toast(el.dataset.text!.startsWith("- ") ? `Copied ${plural(el.dataset.text!.split("\n").length, "URL")}` : "Copied the link"), () => toast("The browser blocked copying")),
  soon: (el) => toast(`${el.dataset.text}: not wired in the mockup`),
  menu: (el) => { S.menu = S.menu === el.dataset.text ? "" : el.dataset.text!; render(); },
  sort: (el) => { const k = el.dataset.text!; S.dir = S.sort === k ? -S.dir : 1; S.sort = k; render(); },
  filter: (el) => { const k = el.dataset.key!, v = new Set(list(k)), x = el.dataset.text!, m = S.menu; v.has(x) ? v.delete(x) : v.add(x); go(here({ [k]: [...v].join(",") }), true); S.menu = m; render(); },
  clear: (el) => go(here({ [el.dataset.key!]: "" }), true),
  clearall: () => go(here({ repo: "", in: "", by: "", q: "" }), true),
  pick: (el) => { const k = el.dataset.text!; S.cursor = S.anchor = k; S.picked.has(k) ? S.picked.delete(k) : S.picked.add(k); render(); },
  pickall: () => { const all = $$("tbody tr[data-ref]").map((x) => x.dataset.ref!); all.every((x) => S.picked.has(x)) ? S.picked.clear() : all.forEach((x) => S.picked.add(x)); render(); },
  unpick: () => { S.picked.clear(); render(); },
  show: (el) => { const k = el.dataset.text as "drafts" | "bots"; S[k] = !S[k]; localStorage.setItem(`mock-${k}`, S[k] ? "1" : "0"); render(); },
  theme: (el) => { localStorage.setItem("mock-theme", el.dataset.text!); paint(); render(); },
  archived: () => { S.archived = !S.archived; render(); },
  palette: goTo,
  hit: (el) => choose(+el.dataset.text!),
  order: (el) => { const g = S.groups.find((x) => x.id === el.dataset.id)!; if ((g.sort === "custom") === (el.dataset.text === "custom")) return; if (el.dataset.text === "custom") g.prs = [...inOrder(g).map(refOf), ...stats(g).missing]; g.sort = el.dataset.text; render(); },
  add: (el) => { const id = el.dataset.id!, g = S.groups.find((x) => x.id === id)!; ask(`Add a pull request to ${short(g)}`, () => prHits([...own(), ...everyone().filter((p) => !isMine(p))].filter((p) => !g.prs.some((r) => sameRef(r, refOf(p)))), (p) => change(`Added ${shortRef(refOf(p))}`, () => { S.groups.find((x) => x.id === id)!.prs.push(refOf(p)); }))); },
  rename: (el) => { const id = el.dataset.id!; ask("New name", () => [], (q) => ({ l: `Rename to “${esc(q)}”`, s: "", i: "edit", h: q, run: () => change("Renamed", () => { S.groups.find((x) => x.id === id)!.name = q; }) })); },
  archive: (el) => { const id = el.dataset.id!, was = S.groups.find((x) => x.id === id)!.archived; S.menu = ""; change(was ? "Restored" : "Archived", () => { S.groups.find((x) => x.id === id)!.archived = !was; }); },
  newgroup: () => ask("Name the new group", () => [], (q) => ({ l: `Create “${esc(q)}”`, s: "", i: "plus", h: q, run: () => { const g = makeGroup(q, []); change(`Created ${q}`, () => { S.groups = [g, ...S.groups]; }); go(groupUrl(g)); } })),
  togroup: (el) => toGroup(el.dataset.id ? [el.dataset.id] : [...S.picked]),
  depend: (el) => {
    const p = find(el.dataset.id!)!, no = new Set([refOf(p).toLowerCase(), ...dependents(refOf(p)), ...dependencies(p).map((d) => d.ref.toLowerCase())]), near = new Set(groupsOf(p).flatMap((g) => g.prs.map((r) => r.toLowerCase())));
    // Its own group first; a PR that already waits on this one would make a circle.
    ask(`${shortRef(refOf(p))} depends on…`, () => prHits([...own(), ...everyone().filter((x) => !isMine(x))].filter((x) => !no.has(refOf(x).toLowerCase())).sort((x, y) => +near.has(refOf(y).toLowerCase()) - +near.has(refOf(x).toLowerCase())), (x) => change(`Now waits for ${shortRef(refOf(x))}`, () => { S.needs = [...S.needs, { pr: refOf(p), on: refOf(x) }]; })));
  },
  unlink: (el) => change("Dependency removed", () => { S.needs = S.needs.filter((n) => !(sameRef(n.pr, el.dataset.id!) && sameRef(n.on, el.dataset.text!))); }),
  drop: (el) => drop(el.dataset.id!, el.dataset.text!.split(" ")),
  look: (el) => { localStorage.setItem("mock-look", el.dataset.text!); go("/"); },
  fold: (el) => { const c = closed(), k = el.dataset.text!; c.has(k) ? c.delete(k) : c.add(k); localStorage.setItem("mock-closed", [...c].join(",")); render(); },
  grip: () => {},
  keys: () => { const d = $<HTMLDialogElement>("#palette"); S.menu = ""; render(); d.innerHTML = `<div class="keys"><h2>Keyboard shortcuts</h2><dl>${[["⌘ K", "Go to anything"], ["1 – 4", "Switch page"], ["/", "Filter, then ↓ into the list"], ["r", "Update now"], ["↑ ↓", "Move, also j and k"], ["Home End", "First, last"], ["↵", "Open; again for GitHub"], ["o", "Open on GitHub"], ["Esc", "Step back"], ["Space", "Select, also x"], ["⇧ ↑ ↓", "Select more"], ["⌘ A", "Select all"], ["c", "Copy the link, or the selected ones"], ["g", "Add to a group"], ["d", "Depends on…"], ["⌫", "Remove from the group"], ["⌥ ↑ ↓", "Move within the group"]].map(([k, l]) => `<dt><kbd>${k}</kbd></dt><dd>${l}</dd>`).join("")}</dl></div>`; d.showModal(); },
};

// ----------------------------------------------------------------- events --

document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement, b = t.closest<HTMLElement>("[data-do]"), l = t.closest("a");
  tipBox.hidden = true;
  if (t.id === "palette") return $<HTMLDialogElement>("#palette").close();
  if (b) return DOES[b.dataset.do!]?.(b);
  if (l) { if (!l.target && !("hard" in l.dataset) && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); go(l.getAttribute("href")!); } return; }
  const tr = t.closest<HTMLElement>("tr[data-ref], tr[data-href]");
  if (tr) S.cursor = tr.dataset.ref ?? "";
  if (tr && !t.closest("input") && !getSelection()?.toString()) return go(tr.dataset.href ?? prUrl(find(tr.dataset.ref!)!));
  if (S.menu && !t.closest(".menu")) { S.menu = ""; render(); }
});
document.addEventListener("change", (e) => { const t = e.target as HTMLSelectElement; if (t.id === "mode") { S.mode = t.value as Mode; render(); } });
document.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === "q") { history.replaceState(null, "", here({ q: t.value })); render(); }
  if (t.id === "pq") { hit = 0; draw(); }
});
const reorder = (ref: string, to: number, quiet = false) => {
  const g = S.groups.find((x) => x.id === route().id); if (!g) return;
  const order = inOrder(g).map(refOf), from = order.indexOf(ref);
  if (to < 0 || to >= order.length || from === to) return;
  const move = () => { const x = S.groups.find((y) => y.id === g.id)!; order.splice(to, 0, order.splice(from, 1)[0]); x.prs = [...order, ...stats(g).missing]; x.sort = "custom"; };
  quiet ? (move(), render()) : change("Order saved as custom", move);
};
document.addEventListener("pointerdown", (e) => {
  const grip = (e.target as HTMLElement).closest<HTMLElement>(".grip"); if (!grip || e.button) return;
  e.preventDefault(); grip.focus();
  const ref = grip.dataset.text!, before = structuredClone({ groups: S.groups, needs: S.needs }), first = $$(".line li").findIndex((x) => x.dataset.ref === ref);
  S.cursor = ref; S.drag = ref; tipBox.hidden = true;
  const over = (ev: PointerEvent) => { const i = $$(".line li").findIndex((x) => { const b = x.getBoundingClientRect(); return ev.clientY >= b.top && ev.clientY < b.bottom; }); if (i >= 0) reorder(ref, i, true); if (ev.clientY < 90) scrollBy(0, -12); if (ev.clientY > innerHeight - 90) scrollBy(0, 12); };
  const end = (undo = false) => {
    removeEventListener("pointermove", over); removeEventListener("pointerup", drop); removeEventListener("pointercancel", cancel); removeEventListener("keydown", esc2, true); S.drag = "";
    const last = $$(".line li").findIndex((x) => x.dataset.ref === ref);
    if (undo) Object.assign(S, before); else if (last !== first) toast("Order saved as custom", () => { Object.assign(S, before); relink(); render(); });
    relink(); render();
  };
  const drop = () => end(), cancel = () => end(true), esc2 = (k: KeyboardEvent) => { if (k.key === "Escape") { k.stopPropagation(); end(true); } };
  addEventListener("pointermove", over); addEventListener("pointerup", drop); addEventListener("pointercancel", cancel); addEventListener("keydown", esc2, true);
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
  if (/INPUT|SELECT|TEXTAREA/.test(t.tagName) && (t as HTMLInputElement).type !== "checkbox") { if (e.key === "Escape") t.blur(); if (t.id === "q" && (e.key === "ArrowDown" || e.key === "Enter")) { e.preventDefault(); const x = $("tbody tr[data-ref]"); if (x) { S.cursor = x.dataset.ref!; render(); $("tbody tr.cursor")?.focus(); } } return; }
  const items = $$(ROWS), open = r.q.get("pr") ?? (!r.page && look() === "inbox" ? $(".inbox .item.on")?.dataset.ref ?? "" : ""), cur = open || S.cursor, at = items.findIndex((x) => x.dataset.ref === cur), inTable = r.page === "prs" && !open, refs = items.map((x) => x.dataset.ref!);
  if ((e.metaKey || e.ctrlKey) && e.key === "a" && inTable) { e.preventDefault(); refs.forEach((x) => S.picked.add(x)); return render(); }
  if (e.metaKey || e.ctrlKey) return;
  const way = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
  if (t.dataset?.do === "grip" && way) { e.preventDefault(); return reorder(t.dataset.text!, refs.indexOf(t.dataset.text!) + way); }
  if (e.altKey) { if (way && r.id && !open && at >= 0) { e.preventDefault(); reorder(cur, at + way); } return; }
  if ((way || e.key === "Home" || e.key === "End") && items.length) {
    e.preventDefault();
    const to = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : Math.max(0, Math.min(items.length - 1, at < 0 ? 0 : at + way));
    if (open) return go(prUrl(find(refs[to])!), true);
    // Shift grows or shrinks the selection from where it started.
    if (e.shiftKey && inTable && at >= 0) {
      if (!S.anchor || !refs.includes(S.anchor)) S.anchor = cur;
      const from = refs.indexOf(S.anchor), span = (x: number) => refs.slice(Math.min(from, x), Math.max(from, x) + 1);
      span(at).forEach((x) => S.picked.delete(x)); span(to).forEach((x) => S.picked.add(x));
      S.cursor = refs[to]; render();
    } else { S.anchor = ""; items[at]?.classList.remove("cursor"); S.cursor = refs[to]; items[to].classList.add("cursor"); }
    const el = $$(ROWS)[to]; if (el.tagName === "TR") { $$("tbody tr[tabindex='0']").forEach((x) => (x.tabIndex = -1)); el.tabIndex = 0; el.focus({ preventScroll: true }); } else (document.activeElement as HTMLElement)?.blur?.();
    el.scrollIntoView({ block: "nearest" }); tipBox.hidden = true;
    return;
  }
  if (/^[1-4]$/.test(e.key)) return go(`/${NAV[+e.key - 1][0]}`);
  if (e.key === "/") { e.preventDefault(); return $("#q") ? $("#q").focus() : goTo(); }
  if (e.key === "?") return DOES.keys(t);
  if (e.key === "r") return DOES.refresh(t);
  const p = find(cur), many = inTable && S.picked.size ? [...S.picked] : p ? [refOf(p)] : [], el = (dataset: Record<string, string>) => ({ dataset } as unknown as HTMLElement);
  if (p && e.key === "Enter" && !/^(A|BUTTON|SUMMARY|INPUT)$/.test(t.tagName)) return open ? void window.open(p.url, "_blank", "noreferrer") : go(prUrl(p));
  if (p && inTable && (e.key === "x" || (e.key === " " && !/^(A|BUTTON|INPUT)$/.test(t.tagName)))) { e.preventDefault(); return DOES.pick(el({ text: refOf(p) })); }
  if (p && e.key === "o") return void window.open(p.url, "_blank", "noreferrer");
  if (many.length && e.key === "c") return DOES.copy(el({ text: many.length > 1 || S.picked.size ? urls(many) : p!.url }));
  if (many.length && e.key === "g") { e.preventDefault(); return toGroup(many); }
  if (p && e.key === "d") { e.preventDefault(); return DOES.depend(el({ id: refOf(p) })); }
  if (e.key === "Backspace" || e.key === "Delete") { const g = inTable && S.picked.size ? shared()[0]?.id : r.page === "groups" ? r.id : ""; if (g && many.length) { const next = refs[at + 1] ?? refs[at - 1] ?? ""; e.preventDefault(); drop(g, many); if (!open && !inTable) { S.cursor = next; render(); } } return; }
  if (e.key === "Escape") { if (S.menu) { S.menu = ""; render(); } else if (S.picked.size) DOES.unpick(t); else if (open) { S.cursor = open; go(here({ pr: "" })); } else if (S.cursor) { S.cursor = ""; (document.activeElement as HTMLElement)?.blur?.(); $(".cursor")?.classList.remove("cursor"); } else if (r.id) go("/groups"); }
});
addEventListener("popstate", render);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);
document.addEventListener("error", (e) => { const i = e.target as HTMLElement; if (i.tagName === "IMG" && i.parentElement?.dataset.tip) i.remove(); }, true);

const tipBox = Object.assign(document.createElement("div"), { id: "tip", hidden: true });
document.body.append(tipBox);
const showTip = (e: Event) => {
  const el = (e.target as HTMLElement).closest?.<HTMLElement>("[data-tip]");
  tipBox.hidden = !el || !!S.drag;
  if (tipBox.hidden || !el) return;
  tipBox.textContent = el.dataset.tip!;
  const b = el.getBoundingClientRect(), w = tipBox.offsetWidth, h = tipBox.offsetHeight;
  tipBox.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, b.left + b.width / 2 - w / 2))}px`;
  tipBox.style.top = `${b.bottom + h + 12 > innerHeight ? b.top - h - 7 : b.bottom + 7}px`;
};
document.addEventListener("mouseover", showTip);
document.addEventListener("focusin", (e) => { if ((e.target as HTMLElement).matches?.(":focus-visible")) showTip(e); });
paint(); render(); load();
