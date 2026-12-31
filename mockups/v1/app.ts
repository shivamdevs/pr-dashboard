// Three directions for the overhaul, on the dashboard's own data and rules:
//   a  Inbox    icon rail, list on the left, the open PR on the right
//   b  Table    top bar, saved views, one sortable table, a page per PR
//   c  Changes  a panel of groups, each group drawn as a merge line
import { esc, icon } from "../../src/web/lib";
import { ago, age, plural } from "../../src/web/format";
import {
  ciView, dependencies, dependents, groupStats, isBot, linkPrs, mergeOrder, neededBy, needsYou, nextStep, refOf, reviewView, sameRef, shortRef, useLinks, WAITING,
  type Group, type Links, type Need, type PR,
} from "../../src/web/model";

type Opt = "a" | "b" | "c";
type Mode = "live" | "loading" | "partial" | "down" | "clear";
const $ = <T extends HTMLElement>(q: string) => document.querySelector(q) as T;
const S = {
  prs: [] as PR[], groups: [] as Group[], needs: [] as Need[], at: "", error: "", ready: false,
  mode: "live" as Mode, sort: "attention", dir: 1, picked: new Set<string>(), closed: new Set<string>(["held", "drafts"]),
  menu: "", q: "",
};
let links: Links = { of: new Map(), neededBy: new Map() };
useLinks(() => links);

// ------------------------------------------------------------------- data --

const get = async (path: string) => {
  const r = await fetch(path);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error ?? r.statusText);
  return body;
};
async function load() {
  try {
    const [open, g] = await Promise.all([get("/api/prs?state=open&who=mine"), get("/api/groups")]);
    S.groups = g.groups; S.needs = g.needs ?? [];
    const have = new Set(open.prs.map((p: PR) => refOf(p).toLowerCase()));
    const refs = [...new Set(S.groups.filter((x) => !x.archived).flatMap((x) => x.prs))].filter((r) => !have.has(r.toLowerCase()));
    const rest = refs.length ? (await get(`/api/prs/refs?refs=${encodeURIComponent(refs.join(","))}`)).prs : [];
    S.prs = [...open.prs, ...rest]; S.at = open.fetchedAt; S.error = "";
  } catch (e) { S.error = (e as Error).message; }
  links = linkPrs(S.prs, S.needs);
  S.ready = true;
  render();
}
const mine = () => S.prs.filter((p) => p.state === "open" && !isBot(p) && (S.mode !== "partial" || !/documentation|rekori/.test(p.repo)));
const open = () => (S.mode === "clear" ? mine().filter((p) => !needsYou(p)) : mine());
const find = (ref: string) => S.prs.find((p) => sameRef(refOf(p), ref));
const active = () => S.groups.filter((g) => !g.archived);
const groupsOf = (p: PR) => active().filter((g) => g.prs.some((r) => sameRef(r, refOf(p))));
const stats = (g: Group) => groupStats(g, find, false);
const unblocks = (p: PR) => [...dependents(refOf(p))].filter((r) => find(r)?.state === "open").length;
const short = (g: Group) => { const [x, ...rest] = g.name.split(" · "); return x.length < 4 && rest.length ? rest.join(" · ") : x; };
const about = (g: Group) => (g.name.startsWith(short(g)) ? g.name.slice(short(g).length).replace(/^ · /, "") : "");

// Corev's words for the same steps, so moving over later needs no relearning.
const WORDS: Record<string, string> = { conflicts: "Fix conflicts", ready: "Merge it", review: "Wait for review", draft: "Finish the draft" };
const step = (p: PR) => { const s = nextStep(p); return { ...s, label: s.label === "Auto-merge on" ? s.label : WORDS[s.key] ?? s.label }; };
const DO: Record<string, [string, string]> = {
  conflicts: ["Fix conflicts", "/conflicts"], ci: ["See failing checks", "/checks"], changes: ["See the review", "/files"], threads: ["Answer threads", "/files"],
  ready: ["Merge", ""], request: ["Ask for a review", ""], behind: ["Update branch", ""], running: ["See checks", "/checks"], review: ["Open", ""],
  blocked: ["See why", ""], after: ["Open", ""], draft: ["Open", ""], checking: ["Open", ""], loading: ["Open", ""], done: ["Open", ""],
};
const byNeed = (a: PR, b: PR) => step(a).rank - step(b).rank || unblocks(b) - unblocks(a) || b.updatedAt.localeCompare(a.updatedAt);
// What frees the most other work comes first, then the most pressing.
const byImpact = (a: PR, b: PR) => unblocks(b) - unblocks(a) || byNeed(a, b);
const sections = () => {
  const all = open(), k = (p: PR) => step(p).key;
  return [
    { id: "now", name: "Do now", prs: all.filter(needsYou).sort(byImpact), empty: "Nothing needs you right now." },
    { id: "others", name: "Waiting on others", prs: all.filter((p) => WAITING.includes(k(p)) && k(p) !== "after").sort(byNeed), empty: "" },
    { id: "held", name: "Held by another PR", prs: mergeOrder(all.filter((p) => k(p) === "after")), empty: "" },
    { id: "drafts", name: "Drafts", prs: all.filter((p) => k(p) === "draft"), empty: "" },
  ].filter((s) => s.prs.length || s.empty);
};

// ---------------------------------------------------------------- routing --

const route = () => {
  const [o = "a", page = "", ...rest] = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const q = new URLSearchParams(location.search);
  return { o: (["a", "b", "c"].includes(o) ? o : "a") as Opt, page, arg: rest.join("/"), q };
};
const url = (o: Opt, page = "", arg = "", q: Record<string, string> = {}) => {
  const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString();
  return "/" + [o, page, ...arg.split("/")].filter(Boolean).map(encodeURIComponent).join("/") + (s ? `?${s}` : "");
};
const prUrl = (p: PR) => {
  const r = route(), ref = refOf(p);
  if (r.o === "b") return url("b", "pr", ref);
  if (r.o === "a") return url("a", r.page, r.arg, { pr: ref });
  return url("c", r.page, r.arg, { pr: ref });
};
const go = (to: string, replace = false) => { history[replace ? "replaceState" : "pushState"](null, "", to); S.menu = ""; render(); };

// ----------------------------------------------------------------- pieces --

const tipA = (t: string) => ` data-tip="${esc(t)}" aria-label="${esc(t)}"`;
const a = (href: string, body: string, cls = "", more = "") => `<a href="${esc(href)}" class="${cls}"${more}>${body}</a>`;
const out = (href: string, body: string, cls = "", more = "") => a(href, body, cls, ` target="_blank" rel="noreferrer"${more}`);
const chip = (p: PR) => { const s = step(p); return `<span class="step ${s.tone}" title="${esc(s.label)}">${icon(s.icon)}<span>${esc(s.label.replace(/^Merge [\w.-]+#/, "Merge #"))}</span></span>`; };
const title = (p: PR) => esc(p.title.replace(/\s*\(v[\d.]+\)$/, ""));
const who = (src: string | null, login: string, tone = "") =>
  `<span class="ava ${tone}"${tipA(login)}>${src ? `<img src="${esc(src)}" alt="" loading="lazy" />` : esc(login[0].toUpperCase())}</span>`;
const people = (p: PR) => {
  const seen = new Map<string, string>();
  for (const r of p.review.reviews) seen.set(r.login, who(r.avatar, `${r.login}: ${r.state.toLowerCase().replaceAll("_", " ")}`, r.state === "APPROVED" ? "good" : r.state === "CHANGES_REQUESTED" ? "critical" : ""));
  for (const r of p.review.requested) if (!seen.has(r.name)) seen.set(r.name, who(r.avatar, `${r.name}: asked`));
  return `<span class="avas">${[...seen.values()].slice(0, 3).join("")}</span>`;
};
// "Passed" only when something ran; a run where every check was skipped says so.
const ci = (p: PR) => {
  const v = ciView(p), c = p.ci.counts;
  if (v.label === "Passing" && !c.pass) return { ...v, tone: "neutral", icon: "minus", label: "No checks ran" };
  return v;
};
const ciText = (p: PR) => {
  const c = p.ci.counts;
  return [c.fail && `${c.fail} failed`, c.pending && `${c.pending} running`, c.pass && `${c.pass} passed`, c.cancelled && `${c.cancelled} cancelled`, c.skip && `${c.skip} skipped`].filter(Boolean).join(", ") || "No checks";
};
const mark = (v: { tone: string; icon: string; label: string }, t = v.label) => `<span class="mark ${v.tone}"${tipA(t)}>${icon(v.icon)}</span>`;
const freed = (p: PR) => { const n = unblocks(p); return n ? `<span class="frees"${tipA(`${plural(n, "PR")} can't merge until this one does`)}>${icon("layers")}${n}</span>` : ""; };
const act = (p: PR, cls = "") => {
  const s = step(p), [label, path] = DO[s.key] ?? ["Open", ""];
  return out(p.url + path, `${esc(label)}${icon("external")}`, `btn ${cls} ${needsYou(p) ? "primary" : ""}`, tipA(`${label} on GitHub`));
};
const bar = (g: Group) => { const s = stats(g), meant = g.prs.length - s.closed; return `<span class="bar"${tipA(`${s.merged} of ${meant} merged`)}><i style="width:${s.progress * 100}%"></i></span><span class="num">${s.merged}/${meant}</span>`; };
const ref = (p: PR) => `<span class="ref">${esc(p.repo.split("/")[1])}#${p.number}</span>`;
const size = (p: PR) => `<span class="num add">+${p.additions.toLocaleString()}</span> <span class="num del">−${p.deletions.toLocaleString()}</span>`;

const alerts = () => S.mode === "partial"
  ? `<div class="alert">${icon("conflict")}<span><b>2 repositories didn't load.</b> GitHub says the sign-in for one account expired. The rest is up to date.</span><button class="btn" data-do="retry">Try again</button></div>` : "";
const skeleton = (n = 8) => `<div class="skels" aria-label="Loading">${"<div class='skel'><i></i><b></b><i></i></div>".repeat(n)}</div>`;
const empty = (i: string, t: string, body = "") => `<div class="empty">${icon(i)}<b>${t}</b>${body ? `<span>${body}</span>` : ""}</div>`;
const down = () => empty("conflict", "Can't reach the dashboard", `${esc(S.error || "The server isn't answering.")}<br><button class="btn primary" data-do="retry">Try again</button>`);
const blocked = () => (S.error || S.mode === "down" ? down() : !S.ready || S.mode === "loading" ? skeleton() : "");

// A PR's place among what it needs and what needs it, nearest first.
function chain(p: PR): PR[] {
  const seen = new Map<string, PR>([[refOf(p).toLowerCase(), p]]);
  const up = (x: PR) => { for (const d of dependencies(x)) if (d.pr && !seen.has(d.ref.toLowerCase())) { seen.set(d.ref.toLowerCase(), d.pr); up(d.pr); } };
  up(p);
  for (const r of dependents(refOf(p))) { const x = find(r); if (x) seen.set(r, x); }
  return mergeOrder([...seen.values()].sort((x, y) => x.number - y.number));
}
const line = (prs: PR[], here?: PR, grip = false) => {
  const first = prs.find((p) => p.state === "open" && !dependencies(p).some((d) => d.pr?.state === "open"));
  return `<ol class="line">${prs.map((p, i) => {
    const s = step(p), linked = i > 0 && dependencies(p).some((d) => sameRef(d.ref, refOf(prs[i - 1])));
    const needs = dependencies(p).filter((d) => d.pr?.state !== "merged" && !(linked && sameRef(d.ref, refOf(prs[i - 1]))));
    return `<li class="${linked ? "linked" : ""} ${here === p ? "here" : ""} ${p.state}" data-ref="${esc(refOf(p))}">
      <span class="node ${s.tone}">${icon(p.state === "open" ? s.icon : p.state)}</span>
      ${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}
      ${ref(p)}
      ${needs.length ? `<span class="after"${tipA(`Merges after ${needs.map((d) => shortRef(d.ref, p.repo)).join(", ")}`)}>${icon("needs")}${esc(shortRef(needs[0].ref, p.repo))}</span>` : ""}
      ${p === first ? `<span class="next">Next</span>` : ""}
      ${chip(p)}
      ${grip ? `<button class="icon-btn" data-do="reorder"${tipA("Move: drag, or ↑ ↓")}>${icon("grip")}</button>` : ""}</li>`;
  }).join("")}</ol>`;
};

function detail(p: PR, o: Opt) {
  const s = step(p), c = ci(p), rv = reviewView(p), gs = groupsOf(p), ch = chain(p);
  const bad = p.ci.checks.filter((x) => x.status === "fail" || x.status === "pending");
  const wait = dependencies(p).filter((d) => d.pr?.state === "open");
  const why = s.key === "after" ? `Ready, but ${wait.map((d) => shortRef(d.ref, p.repo)).join(" and ")} must merge first.`
    : s.key === "ready" ? `Approved and passing.${unblocks(p) ? ` ${plural(unblocks(p), "PR")} ${unblocks(p) === 1 ? "is" : "are"} waiting on this.` : ""}`
    : s.key === "conflicts" ? `Clashes with ${p.base}.` : s.key === "request" ? "Needs a review and nobody has been asked."
    : s.key === "ci" ? `${bad.map((x) => x.name).slice(0, 2).join(", ")}` : s.key === "threads" ? "Reviewers are waiting for an answer." : s.key === "running" ? ciText(p) : "";
  return `<article class="detail">
    <header><div class="crumb">${out(p.url, `${ref(p)}${icon("external")}`, "quiet")}${gs.map((g) => a(url(o, "group", g.id), `${icon("group")}${esc(short(g))}`, "quiet")).join("")}
      <span class="spacer"></span><button class="icon-btn" data-do="copy" data-text="${esc(p.url)}"${tipA("Copy link  c")}>${icon("link")}</button>
      ${o !== "b" ? a(url(o, route().page, route().arg), icon("x"), "icon-btn close", tipA("Close  Esc")) : ""}</div>
      <h1>${title(p)}</h1>
      <div class="meta">${size(p)}<span>${plural(p.files, "file")}</span><span>updated ${ago(p.updatedAt)}</span></div></header>
    <section class="do ${s.tone}"><span class="node ${s.tone}">${icon(s.icon)}</span><div><b>${esc(s.label)}</b><span>${esc(why)}</span></div>${act(p)}</section>
    ${ch.length > 1 ? `<section><h2>Merge order <span class="num">${ch.indexOf(p) + 1} of ${ch.length}</span></h2>${line(ch.length > 7 ? ch.slice(Math.max(0, ch.indexOf(p) - 3), ch.indexOf(p) + 4) : ch, p)}</section>` : ""}
    <section class="facts">
      <a href="${p.url}/files" target="_blank" rel="noreferrer">${mark(rv)}<b>${rv.label}</b><span class="sub">${people(p)}</span></a>
      <a href="${p.url}/checks" target="_blank" rel="noreferrer">${mark(c)}<b>${c.label}</b><span class="sub">${ciText(p)}</span></a>
      <a href="${p.url}" target="_blank" rel="noreferrer">${mark({ tone: p.threads.unresolved ? "serious" : "neutral", icon: "thread", label: "Threads" })}<b>${p.threads.unresolved ? `${p.threads.unresolved} open` : "No open threads"}</b><span class="sub">${plural(p.comments, "comment")}</span></a>
      <a href="${p.url}/commits" target="_blank" rel="noreferrer">${mark({ tone: "neutral", icon: "branch", label: "Branch" })}<b class="mono">${esc(p.head)}</b><span class="sub mono">into ${esc(p.base)}</span></a>
    </section>
    ${bad.length ? `<section><h2>Checks</h2><ul class="checks">${bad.map((x) => `<li>${out(x.url ?? p.url, `${mark({ tone: x.status === "fail" ? "critical" : "warning", icon: x.status === "fail" ? "x" : "clock", label: x.status })}${esc(x.name)}`)}</li>`).join("")}</ul></section>` : ""}
  </article>`;
}

const groupHead = (g: Group, o: Opt) => `<header class="page-head"><div><h1>${esc(short(g))}</h1><p>${esc(about(g))}</p></div>
  <div class="tools">${bar(g)}<button class="btn" data-do="copy" data-text="${esc(g.prs.map((r) => `- https://github.com/${r.replace("#", "/pull/")}`).join("\n"))}">${icon("link")}Copy URLs</button>
  <button class="icon-btn" data-do="soon" data-text="Edit group"${tipA("Edit")}>${icon("edit")}</button><button class="btn" data-do="soon" data-text="Add pull requests">${icon("plus")}Add</button></div></header>`;
const ordered = (g: Group) => { const s = stats(g).prs; return [...s.filter((p) => p.state !== "open"), ...mergeOrder(s.filter((p) => p.state === "open"))]; };
const nextUp = (g: Group) => stats(g).prs.filter((p) => needsYou(p)).sort(byImpact)[0];

// --------------------------------------------------------------- option a --

function inboxRow(p: PR, sel: boolean) {
  return a(prUrl(p), `<span class="node ${step(p).tone}">${icon(step(p).icon)}</span><span class="two"><span class="t">${title(p)}</span><span class="under"><b class="tone ${step(p).tone}">${esc(step(p).label)}</b>${ref(p)}</span></span>${freed(p)}<span class="num when">${age(p.updatedAt)}</span>`, `item ${sel ? "on" : ""}`, ` data-ref="${esc(refOf(p))}"${sel ? ' aria-current="true"' : ""}`);
}
function optionA() {
  const r = route(), sel = find(r.q.get("pr") ?? ""), nav: [string, string, string][] = [["", "inbox", "Inbox"], ["groups", "group", "Groups"], ["all", "open", "All pull requests"]];
  const now = open().filter(needsYou).length;
  let left = blocked(), g: Group | undefined;
  if (!left) {
    if (r.page === "group" && (g = S.groups.find((x) => x.id === r.arg))) {
      left = `<div class="pane-head">${a(url("a", "groups"), icon("back"), "icon-btn", tipA("Groups"))}<h1>${esc(short(g))}</h1><span class="spacer"></span>${bar(g)}<button class="icon-btn" data-do="copy" data-text="${esc(g.prs.map((x) => `- https://github.com/${x.replace("#", "/pull/")}`).join("\n"))}"${tipA("Copy URLs")}>${icon("link")}</button></div>${ordered(g).map((p) => inboxRow(p, p === sel)).join("")}`;
    } else if (r.page === "groups") {
      left = `<div class="pane-head"><h1>Groups</h1><span class="spacer"></span><button class="icon-btn" data-do="soon" data-text="New group"${tipA("New group")}>${icon("plus")}</button></div>${active().map((x) => a(url("a", "group", x.id), `<span class="node ${stats(x).status.tone}">${icon(stats(x).status.icon)}</span><span class="two"><span class="t">${esc(short(x))}</span><span class="under"><b class="tone ${stats(x).status.tone}">${esc(stats(x).status.label)}</b></span></span>${bar(x)}`, "item")).join("")}`;
    } else if (r.page === "all") {
      left = `<div class="pane-head"><h1>All pull requests</h1><span class="num">${open().length}</span></div>${[...open()].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)).map((p) => inboxRow(p, p === sel)).join("")}`;
    } else {
      left = `<div class="pane-head"><h1>Inbox</h1><span class="spacer"></span><button class="icon-btn" data-do="palette"${tipA("Search  ⌘K")}>${icon("search")}</button></div>${sections().map((s) => {
        const shut = S.closed.has(s.id);
        return `<section class="sec"><button class="sec-head" data-do="fold" data-text="${s.id}" aria-expanded="${!shut}">${icon("chevron", shut ? "" : "turn")}${s.name}<span class="num">${s.prs.length}</span></button>${shut ? "" : s.prs.length ? s.prs.map((p) => inboxRow(p, p === sel)).join("") : empty("check", s.empty, "Reviews and checks show up here when they need you.")}</section>`;
      }).join("")}`;
    }
  }
  return `<div class="a ${sel ? "has-sel" : ""}"><nav class="rail" aria-label="Main"><span class="logo">${icon("open")}</span>${nav.map(([p, i, l]) => a(url("a", p), `${icon(i)}${p === "" && now ? `<em>${now}</em>` : ""}<span class="lbl">${l}</span>`, (r.page === p || (p === "groups" && r.page === "group")) ? "on" : "", tipA(l))).join("")}</nav>
    <div class="pane">${alerts()}${left}</div>
    <main class="right">${blocked() ? "" : sel ? detail(sel, "a") : empty("inbox", "Pick a pull request", "<kbd>j</kbd> <kbd>k</kbd> to move, <kbd>↵</kbd> to open on GitHub")}</main></div>`;
}

// --------------------------------------------------------------- option b --

const VIEWS: [string, string, (p: PR) => boolean][] = [
  ["", "All", () => true], ["you", "Needs you", needsYou], ["ready", "Ready", (p) => step(p).key === "ready"],
  ["others", "Waiting", (p) => WAITING.includes(step(p).key)], ["drafts", "Drafts", (p) => p.draft],
];
const COLS: [string, string, (x: PR, y: PR) => number][] = [
  ["title", "Pull request", (x, y) => x.title.localeCompare(y.title)], ["attention", "Next step", byNeed], ["review", "Review", (x, y) => reviewView(x).label.localeCompare(reviewView(y).label)],
  ["ci", "CI", (x, y) => ci(x).label.localeCompare(ci(y).label)], ["group", "Group", (x, y) => (groupsOf(x)[0]?.name ?? "~").localeCompare(groupsOf(y)[0]?.name ?? "~")], ["size", "Size", (x, y) => y.additions + y.deletions - x.additions - x.deletions], ["updated", "Updated", (x, y) => y.updatedAt.localeCompare(x.updatedAt)],
];
const multi = (key: string, label: string, options: [string, string, number][]) => {
  const on = (route().q.get(key) ?? "").split(",").filter(Boolean);
  return `<div class="multi"><button class="btn ${on.length ? "set" : ""}" data-do="menu" data-text="${key}" aria-expanded="${S.menu === key}">${label}${on.length ? `<span class="num">${on.length}</span>` : ""}${icon("down")}</button>${S.menu === key ? `<div class="menu">${options.map(([v, l, n]) => `<button role="menuitemcheckbox" aria-checked="${on.includes(v)}" data-do="filter" data-key="${key}" data-text="${esc(v)}"><span class="box">${on.includes(v) ? icon("check") : ""}</span>${esc(l)}<span class="num">${n}</span></button>`).join("")}</div>` : ""}</div>`;
};
function table(prs: PR[]) {
  const cmp = COLS.find((c) => c[0] === S.sort)![2], rows = [...prs].sort((x, y) => S.dir * cmp(x, y)), all = rows.length > 0 && rows.every((p) => S.picked.has(refOf(p)));
  if (!rows.length) return empty("check", "Nothing here", "Clear a filter, or pick another view.");
  return `<table><thead><tr><th class="ck"><input type="checkbox" data-do="pickall" aria-label="Select all" ${all ? "checked" : ""}></th>${COLS.map(([k, l]) => `<th class="c-${k}" aria-sort="${S.sort === k ? (S.dir > 0 ? "ascending" : "descending") : "none"}"><button data-do="sort" data-text="${k}">${l}${S.sort === k ? icon("down", S.dir > 0 ? "" : "flip") : ""}</button></th>`).join("")}<th></th></tr></thead><tbody>${rows.map((p) => {
    const g = groupsOf(p)[0], c = ci(p), rv = reviewView(p);
    return `<tr data-ref="${esc(refOf(p))}" class="${S.picked.has(refOf(p)) ? "on" : ""}"><td class="ck"><input type="checkbox" data-do="pick" data-text="${esc(refOf(p))}" aria-label="Select ${esc(refOf(p))}" ${S.picked.has(refOf(p)) ? "checked" : ""}></td>
      <td class="c-title">${a(prUrl(p), `<span class="t">${title(p)}</span>`, "name")}${ref(p)}</td><td>${chip(p)}${freed(p)}</td><td class="c-review">${mark(rv)}${people(p)}</td><td class="c-ci">${mark(c, `${c.label}: ${ciText(p)}`)}</td>
      <td class="c-group">${g ? a(url("b", "group", g.id), esc(short(g)), "quiet") : ""}</td><td class="c-size">${size(p)}</td><td class="num when c-updated">${age(p.updatedAt)}</td><td>${out(p.url, icon("external"), "icon-btn", tipA("Open on GitHub"))}</td></tr>`;
  }).join("")}</tbody></table>`;
}
function optionB() {
  const r = route(), v = VIEWS.find((x) => x[0] === (r.q.get("view") ?? "")) ?? VIEWS[0], pr = r.page === "pr" ? find(r.arg) : undefined, g = S.groups.find((x) => x.id === r.arg);
  let body = blocked();
  if (!body && pr) body = `<div class="narrow">${a(url("b"), `${icon("back")}Pull requests`, "quiet back")}${detail(pr, "b")}</div>`;
  else if (!body && r.page === "group" && g) body = `<div class="wide">${a(url("b", "groups"), `${icon("back")}Groups`, "quiet back")}${groupHead(g, "b")}${line(ordered(g), undefined, true)}</div>`;
  else if (!body && r.page === "groups") body = `<div class="wide"><header class="page-head"><div><h1>Groups</h1></div><button class="btn primary" data-do="soon" data-text="New group">${icon("plus")}New group</button></header><table class="g"><tbody>${active().map((x) => `<tr><td>${a(url("b", "group", x.id), `<span class="t">${esc(short(x))}</span>`, "name")}<span class="t sub">${esc(about(x))}</span></td><td><span class="step ${stats(x).status.tone}">${icon(stats(x).status.icon)}<span>${esc(stats(x).status.label)}</span></span></td><td class="prog">${bar(x)}</td><td class="when num">${ago(x.updatedAt)}</td></tr>`).join("")}</tbody></table></div>`;
  else if (!body) {
    const count = (f: (p: PR) => string[]) => { const m = new Map<string, number>(); open().forEach((p) => f(p).forEach((k) => m.set(k, (m.get(k) ?? 0) + 1))); return m; };
    const repos = count((p) => [p.repo]), gr = count((p) => groupsOf(p).map((x) => x.id)), fr = (r.q.get("repo") ?? "").split(",").filter(Boolean), fg = (r.q.get("in") ?? "").split(",").filter(Boolean), q = S.q.toLowerCase();
    const rows = open().filter(v[2]).filter((p) => (!fr.length || fr.includes(p.repo)) && (!fg.length || groupsOf(p).some((x) => fg.includes(x.id))) && (!q || `${p.title} ${refOf(p)} ${p.head}`.toLowerCase().includes(q)));
    body = `<div class="wide"><div class="bar-row"><div class="tabs">${VIEWS.map(([k, l, f]) => a(url("b", "", "", { view: k, repo: fr.join(","), in: fg.join(",") }), `${l}<span class="num">${open().filter(f).length}</span>`, k === v[0] ? "on" : "")).join("")}</div><span class="spacer"></span>
      ${multi("repo", "Repository", [...repos].map(([k, n]) => [k, k.split("/")[1], n]))}${multi("in", "Group", active().filter((x) => gr.has(x.id)).map((x) => [x.id, short(x), gr.get(x.id)!]))}
      <label class="search">${icon("search")}<input id="q" type="search" placeholder="Search" value="${esc(S.q)}" aria-label="Search"><kbd>/</kbd></label></div>${table(rows)}</div>`;
  }
  const tab = r.page.startsWith("group") ? "groups" : "";
  return `<div class="b"><header class="top"><span class="logo">${icon("open")}</span><nav class="seg" aria-label="Main">${a(url("b"), `${icon("open")}Pull requests`, tab ? "" : "on")}${a(url("b", "groups"), `${icon("group")}Groups`, tab ? "on" : "")}</nav><span class="spacer"></span><button class="btn" data-do="palette">${icon("search")}<span class="lbl">Go to</span><kbd>⌘K</kbd></button></header>
    <main>${alerts()}${body}</main>${S.picked.size ? `<div class="bulk" role="toolbar" aria-label="Selected"><b>${S.picked.size} selected</b><button class="btn" data-do="copy" data-text="${esc([...S.picked].map((x) => `- https://github.com/${x.replace("#", "/pull/")}`).join("\n"))}">${icon("link")}Copy URLs</button><button class="btn" data-do="soon" data-text="Add to group">${icon("group")}Add to group</button><button class="btn" data-do="soon" data-text="Set merge order">${icon("needs")}Set order</button><button class="icon-btn" data-do="unpick"${tipA("Clear")}>${icon("x")}</button></div>` : ""}</div>`;
}

// --------------------------------------------------------------- option c --

const train = (prs: PR[], sel?: PR) => `<div class="train">${prs.map((p, i) => {
  const s = step(p), linked = i > 0 && dependencies(p).some((d) => sameRef(d.ref, refOf(prs[i - 1])));
  return a(prUrl(p), `<span class="node ${p.state === "merged" ? "merged" : s.tone}">${icon(p.state === "open" ? s.icon : p.state)}</span><span class="num">${p.number}</span>`, `car ${linked ? "linked" : ""} ${p === sel ? "on" : ""} ${p.state}`, ` data-ref="${esc(refOf(p))}"${tipA(`${p.title}\n${s.label}`)}`);
}).join("")}</div>`;
const inline = (prs: PR[], sel?: PR) => (sel && prs.includes(sel) ? `<div class="inline">${detail(sel, "c")}</div>` : "");
function optionC() {
  const r = route(), sel = find(r.q.get("pr") ?? ""), g = r.page === "group" ? S.groups.find((x) => x.id === r.arg) : undefined, solo = open().filter((p) => !groupsOf(p).length);
  const gs = [...active()].sort((x, y) => stats(y).needYou - stats(x).needYou);
  let body = blocked();
  if (!body && g) body = `${groupHead(g, "c")}${train(ordered(g), sel)}${inline(ordered(g), sel)}<h2 class="lead">Merge order</h2>${line(ordered(g), sel, true)}`;
  else if (!body && r.page === "solo") body = `<header class="page-head"><div><h1>Not in a group</h1></div></header>${solo.length ? line(solo, sel) + inline(solo, sel) : empty("check", "Every pull request is in a group")}`;
  else if (!body) body = `<header class="page-head"><div><h1>Changes</h1><p>${S.mode === "clear" ? "Nothing needs you right now." : `${plural(open().filter(needsYou).length, "PR")} need you in ${plural(gs.filter((x) => stats(x).needYou).length, "change")}`}</p></div></header>${gs.map((x) => {
    const prs = ordered(x), n = S.mode === "clear" ? undefined : nextUp(x);
    return `<section class="change"><header>${a(url("c", "group", x.id), `<h2>${esc(short(x))}</h2>`, "name")}<span class="grow"><span class="t sub">${esc(about(x))}</span>${bar(x)}</span>${n ? `<span class="todo">${a(prUrl(n), ref(n), "quiet")}${act(n)}</span>` : `<span class="step ${stats(x).status.tone}">${icon("clock")}<span>Waiting on others</span></span>`}</header>${train(prs, sel)}${inline(prs, sel)}</section>`;
  }).join("")}`;
  return `<div class="c"><nav class="side" aria-label="Main"><span class="brand"><span class="logo">${icon("open")}</span>Changes</span>${a(url("c"), `${icon("home")}<span class="t">Overview</span>`, r.page ? "" : "on")}<h3>Groups<button class="icon-btn" data-do="soon" data-text="New group"${tipA("New group")}>${icon("plus")}</button></h3>${gs.map((x) => a(url("c", "group", x.id), `<i class="dot ${stats(x).status.tone}"></i><span class="t">${esc(short(x))}</span><span class="num">${stats(x).open}</span>`, r.arg === x.id ? "on" : "", tipA(`${x.name}: ${stats(x).status.label}`))).join("")}${a(url("c", "solo"), `<i class="dot"></i><span class="t">Not in a group</span><span class="num">${solo.length}</span>`, r.page === "solo" ? "on" : "")}<span class="spacer"></span><button class="btn" data-do="palette">${icon("search")}Go to<kbd>⌘K</kbd></button></nav><main>${alerts()}${body}</main></div>`;
}

// ------------------------------------------------------------------ shell --

const NAMES: [Opt, string][] = [["a", "Inbox"], ["b", "Table"], ["c", "Changes"]];
const MODES: [Mode, string][] = [["live", "Your data"], ["loading", "Loading"], ["partial", "One account failing"], ["down", "Offline"], ["clear", "Nothing to do"]];
const theme = () => localStorage.getItem("mock-theme") ?? "system";
const paint = () => { const t = theme(); document.documentElement.classList.toggle("dark", t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches)); };
function render() {
  const r = route(), was = document.activeElement?.id, y = $(".pane")?.scrollTop ?? 0, key = `${r.o}/${r.page}/${r.arg}`;
  $("#app").innerHTML = { a: optionA, b: optionB, c: optionC }[r.o]();
  if ($("#app").dataset.key === key && $(".pane")) $(".pane").scrollTop = y;
  if ($("#app").dataset.key !== key) scrollTo(0, 0);
  $("#app").dataset.key = key;
  $("#mock").innerHTML = `<b>Mockup</b><div class="seg">${NAMES.map(([o, l], i) => a(url(o), `<kbd>${i + 1}</kbd>${l}`, o === r.o ? "on" : "")).join("")}</div><select id="mode" aria-label="State to show">${MODES.map(([m, l]) => `<option value="${m}" ${m === S.mode ? "selected" : ""}>${l}</option>`).join("")}</select><select id="theme" aria-label="Theme">${["system", "light", "dark"].map((t) => `<option ${t === theme() ? "selected" : ""}>${t}</option>`).join("")}</select>`;
  if (was === "q") { const q = $<HTMLInputElement>("#q"); q?.focus(); q?.setSelectionRange(q.value.length, q.value.length); }
  document.title = `${NAMES.find((n) => n[0] === r.o)![1]} · mockup`;
}
function toast(text: string) {
  const t = document.createElement("div");
  t.textContent = text; $("#toasts").append(t); setTimeout(() => t.remove(), 3200);
}
let hit = 0;
const hits = (q: string) => [
  ...open().map((p) => ({ to: prUrl(p), l: title(p), s: ref(p), i: step(p).icon, h: `${p.title} ${refOf(p)} ${p.head}` })),
  ...active().map((g) => ({ to: url(route().o, "group", g.id), l: esc(short(g)), s: "Group", i: "group", h: g.name })),
].filter((x) => x.h.toLowerCase().includes(q.toLowerCase())).slice(0, 9);
function palette(q = "") {
  const d = $<HTMLDialogElement>("#palette");
  if (!d.open) { d.innerHTML = `<label>${icon("search")}<input id="pq" placeholder="Go to a pull request or group" aria-label="Go to"></label><div id="hits"></div>`; d.showModal(); }
  $("#hits").innerHTML = hits(q).map((h, i) => a(h.to, `${icon(h.i)}<span class="t">${h.l}</span>${h.s}`, i === hit ? "on" : "")).join("") || empty("search", "No match");
}
const DOES: Record<string, (el: HTMLElement) => void> = {
  retry: () => { S.mode = "live"; S.ready = false; render(); load(); },
  copy: (el) => navigator.clipboard.writeText(el.dataset.text!).then(() => toast(el.dataset.text!.startsWith("- ") ? `Copied ${plural(el.dataset.text!.split("\n").length, "URL")}` : "Copied the link"), () => toast("The browser blocked copying")),
  soon: (el) => toast(`${el.dataset.text}: not part of the mockup`),
  reorder: () => toast("Reordering works as it does today; not part of the mockup"),
  fold: (el) => { const k = el.dataset.text!; S.closed.has(k) ? S.closed.delete(k) : S.closed.add(k); render(); },
  sort: (el) => { const k = el.dataset.text!; S.dir = S.sort === k ? -S.dir : 1; S.sort = k; render(); },
  menu: (el) => { S.menu = S.menu === el.dataset.text ? "" : el.dataset.text!; render(); },
  filter: (el) => {
    const r = route(), k = el.dataset.key!, v = new Set((r.q.get(k) ?? "").split(",").filter(Boolean)), x = el.dataset.text!;
    v.has(x) ? v.delete(x) : v.add(x);
    v.size ? r.q.set(k, [...v].join(",")) : r.q.delete(k);
    history.replaceState(null, "", location.pathname + (r.q.size ? `?${r.q}` : "")); render();
  },
  pick: (el) => { const k = el.dataset.text!; S.picked.has(k) ? S.picked.delete(k) : S.picked.add(k); render(); },
  pickall: () => { const all = [...document.querySelectorAll<HTMLElement>("tbody tr[data-ref]")].map((x) => x.dataset.ref!); all.every((x) => S.picked.has(x)) ? S.picked.clear() : all.forEach((x) => S.picked.add(x)); render(); },
  unpick: () => { S.picked.clear(); render(); },
  palette: () => { hit = 0; palette(); },
};
document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement, b = t.closest<HTMLElement>("[data-do]"), l = t.closest("a");
  if (t.id === "palette") return $<HTMLDialogElement>("#palette").close();
  if (b) { DOES[b.dataset.do!]?.(b); return; }
  if (l && !l.target && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); $<HTMLDialogElement>("#palette").close(); return go(l.getAttribute("href")!); }
  const row = t.closest<HTMLElement>("tbody tr[data-ref]");
  if (row && !l && !t.closest("input") && !getSelection()?.toString()) return go(prUrl(find(row.dataset.ref!)!));
  if (S.menu && !t.closest(".menu")) { S.menu = ""; render(); }
});
document.addEventListener("change", (e) => {
  const t = e.target as HTMLSelectElement;
  if (t.id === "mode") { S.mode = t.value as Mode; render(); }
  if (t.id === "theme") { localStorage.setItem("mock-theme", t.value); paint(); }
});
document.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === "q") { S.q = t.value; render(); }
  if (t.id === "pq") { hit = 0; palette(t.value); }
});
document.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement, d = $<HTMLDialogElement>("#palette"), r = route();
  if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); hit = 0; return d.open ? d.close() : palette(); }
  if (d.open) {
    const q = $<HTMLInputElement>("#pq").value, n = hits(q).length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); hit = n ? (hit + (e.key === "ArrowDown" ? 1 : n - 1)) % n : 0; palette(q); }
    if (e.key === "Enter") { e.preventDefault(); const h = hits(q)[hit]; if (h) { d.close(); go(h.to); } }
    return;
  }
  if (/INPUT|SELECT|TEXTAREA/.test(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) { if (e.key === "Escape") t.blur(); return; }
  if ("123".includes(e.key)) return go(url(NAMES[+e.key - 1][0]));
  if (e.key === "/") { e.preventDefault(); return $("#q") ? $("#q").focus() : palette(); }
  const rows = [...document.querySelectorAll<HTMLElement>(".pane .item[data-ref], tbody tr[data-ref], .train .car")], cur = r.q.get("pr") ?? $("tr.cursor")?.dataset.ref ?? "", at = rows.findIndex((x) => x.dataset.ref === cur);
  if ((e.key === "j" || e.key === "k") && rows.length) {
    const x = rows[Math.max(0, Math.min(rows.length - 1, at < 0 ? 0 : at + (e.key === "j" ? 1 : -1)))];
    if (r.o === "b") { rows[at]?.classList.remove("cursor"); x.classList.add("cursor"); x.scrollIntoView({ block: "nearest" }); }
    else { go(prUrl(find(x.dataset.ref!)!), !!cur); $(r.o === "a" ? ".item.on" : ".car.on")?.scrollIntoView({ block: "nearest" }); }
  }
  const p = find(cur) ?? (r.page === "pr" ? find(r.arg) : undefined);
  if (e.key === "Enter" && p && t.tagName !== "A" && t.tagName !== "BUTTON") r.o === "b" && r.page !== "pr" ? go(prUrl(p)) : window.open(p.url, "_blank", "noreferrer");
  if (e.key === "x" && r.o === "b" && p) { S.picked.has(cur) ? S.picked.delete(cur) : S.picked.add(cur); render(); $(`tr[data-ref="${cur}"]`)?.classList.add("cursor"); }
  if (e.key === "c" && p) navigator.clipboard.writeText(p.url).then(() => toast("Copied the link"), () => toast("The browser blocked copying"));
  if (e.key === "Escape") { if (S.menu) { S.menu = ""; render(); } else if (r.q.get("pr")) go(url(r.o, r.page, r.arg)); else if (r.page === "pr") go(url("b")); }
});
addEventListener("popstate", render);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);
paint(); render(); load();

// One tooltip for everything with data-tip, on hover and on keyboard focus.
const tipBox = Object.assign(document.createElement("div"), { id: "tip", hidden: true });
document.body.append(tipBox);
const showTip = (e: Event) => {
  const el = (e.target as HTMLElement).closest?.<HTMLElement>("[data-tip]");
  tipBox.hidden = !el;
  if (!el) return;
  tipBox.textContent = el.dataset.tip!;
  const b = el.getBoundingClientRect(), w = tipBox.offsetWidth, h = tipBox.offsetHeight;
  tipBox.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, b.left + b.width / 2 - w / 2))}px`;
  tipBox.style.top = `${b.bottom + h + 12 > innerHeight ? b.top - h - 7 : b.bottom + 7}px`;
};
document.addEventListener("mouseover", showTip);
document.addEventListener("focusin", showTip);
// A picture that can't load falls back to the person's initial.
document.addEventListener("error", (e) => { const i = e.target as HTMLElement; if (i.tagName === "IMG" && i.parentElement) i.replaceWith(i.parentElement.dataset.tip![0].toUpperCase()); }, true);
document.addEventListener("click", () => (tipBox.hidden = true));
