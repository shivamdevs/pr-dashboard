// /: where everything stands, for you. Your PRs that need you, reviews you're asked for,
// what's waiting on others, groups in flight, and each repository at a glance.
import { loadRefs, prByRef, showing, store, want } from "../data";
import { hiddenBy, prsHref, QUICK, savedFilters, saveFilters } from "../filters";
import { age, ago, badge, days, el, esc, help, icon, n, on, plural, tip, setHtml } from "../lib";
import { ciView, groupStats, needsYou, nextStep, STEPS, WAITING, type PR } from "../model";
import { groupCard } from "./groups";

const requested = QUICK.find((q) => q.key === "requested")!.test;

export const overviewPage = {
  title: () => "Overview",
  mount: () => `<header class="page-head">
      <div><h1>${icon("home")}Overview ${help("Your pull requests across every repository you track and every gh account, plus the reviews others are waiting on from you.")}</h1>
      <p class="sub" id="ov-sub"></p></div>
      <div class="actions" id="ov-hide"></div>
    </header>
    <div id="ov"></div>`,

  update() {
    const hide = savedFilters().hide;
    const shown = hiddenBy({ hide });
    const mineE = want("open:mine");
    const allE = want("open:all");
    const mergedE = want("merged:mine");
    const mine = mineE.prs.filter(shown);
    const all = allE.prs.filter(shown);
    const merged = mergedE.prs.filter((p) => days(p.mergedAt) <= 7);
    const groups = store.groups.filter((g) => !g.archived);
    showing([...mineE.prs.map((p) => `${p.repo}#${p.number}`), ...groups.flatMap((g) => g.prs)]);
    loadRefs(groups.flatMap((g) => g.prs));

    setHtml("ov-hide", ["drafts", "bots"]
      .map((h) => `<button class="chip toggle${hide.includes(h) ? " on" : ""}" data-action="ov-hide" data-v="${h}" aria-pressed="${hide.includes(h)}"${tip(`${hide.includes(h) ? "Show" : "Hide"} ${h} here and in the pull request list`)}>${icon(h === "drafts" ? "draft" : "bot")}${hide.includes(h) ? "Hiding" : "Hide"} ${h}</button>`)
      .join(""));

    if (!mineE.loaded && !allE.loaded) {
      setHtml("ov", `<div class="empty"><span class="spin"></span>Loading…</div>`);
      return;
    }
    if (!store.tracked.length) {
      setHtml("ov", `<div class="empty">${icon("repo", "big")}<h2>Track a repository to start</h2><p>Pick repositories from any gh account; their pull requests show up here.</p>
        <a class="btn primary" href="/repos?add=1">${icon("plus")}Add repositories</a></div>`);
      return;
    }
    const repos = new Set(mine.map((p) => p.repo));
    el("ov-sub").textContent = `${plural(mine.length, "open pull request")} by you in ${plural(repos.size, "repository", "repositories")}`;

    const you = mine.filter(needsYou).sort((a, b) => nextStep(a).rank - nextStep(b).rank || b.updatedAt.localeCompare(a.updatedAt));
    const asks = all.filter((p) => requested(p, store.me) && !p.draft).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const ready = mine.filter((p) => nextStep(p).key === "ready");
    const failing = mine.filter((p) => ciView(p).label === "Failing");
    const waitingKeys = WAITING;
    const waiting = mine.filter((p) => waitingKeys.includes(nextStep(p).key));

    const stat = (o: { label: string; value: number; iconName: string; tone: string; href: string; helpText: string; loading?: boolean }) =>
      `<div class="stat"><a class="stat-main" href="${esc(o.href)}">
        <span class="stat-top"><span class="stat-icon tone-${o.tone}">${icon(o.iconName)}</span><span class="stat-label">${esc(o.label)}</span></span>
        <span class="stat-value${o.value ? "" : " zero"}">${o.loading ? `<span class="spin"></span>` : n(o.value)}</span></a>
        <span class="stat-help">${help(o.helpText)}</span></div>`;

    setHtml("ov", `
      <div class="stats">
        ${stat({ label: "Needs you", value: you.length, iconName: "bolt", tone: "serious", href: prsHref({ quick: "you" }), helpText: "Your open PRs with something for you to do: fix CI or conflicts, answer reviews, update the branch, request a review, or merge." })}
        ${stat({ label: "Asks for your review", value: asks.length, iconName: "eye", tone: "warning", href: prsHref({ who: "all", quick: "requested" }), helpText: "Open PRs where one of your accounts is a requested reviewer. Requests to a team aren't counted.", loading: !allE.loaded })}
        ${stat({ label: "Ready to merge", value: ready.length, iconName: "check", tone: "good", href: prsHref({ quick: "ready" }), helpText: "Approved, checks pass, GitHub says it can merge, and nothing it depends on is still open." })}
        ${stat({ label: "CI failing", value: failing.length, iconName: "x", tone: "critical", href: prsHref({ quick: "failing" }), helpText: "A check failed on the latest commit. Re-runs replace earlier runs, so a fixed flake doesn't count." })}
        ${stat({ label: "Waiting on others", value: waiting.length, iconName: "hourglass", tone: "neutral", href: prsHref({ step: waitingKeys }), helpText: "Waiting for a review, for CI, for GitHub, or for a pull request they depend on; nothing for you to do yet." })}
        ${stat({ label: "Merged this week", value: merged.length, iconName: "merged", tone: "merged", href: prsHref({ state: "merged" }), helpText: "Your PRs merged in the last 7 days.", loading: !mergedE.loaded })}
      </div>

      ${mine.length ? stepBar(mine) : ""}

      <div class="ov-grid">
        ${card("Needs you", "bolt", "serious", "Most pressing first: conflicts and failing CI, then requested changes and open threads, then the rest.",
          you.slice(0, 7).map((p) => mini(p, badge(nextStep(p).tone, nextStep(p).icon, nextStep(p).label))).join("") ||
            emptyLine("check", "Nothing needs you right now."),
          you.length > 7 ? `<a href="${esc(prsHref({ quick: "you" }))}">All ${n(you.length)}</a>` : "")}
        ${card("Asks for your review", "eye", "warning", "Oldest request first. Open them on GitHub to review.",
          !allE.loaded ? `<div class="empty small"><span class="spin"></span>Loading everyone's pull requests…</div>` :
          asks.slice(0, 7).map((p) => mini(p, `<span class="muted small"${tip(`Updated ${ago(p.updatedAt)}`)}>${icon("clock")}${age(p.updatedAt)}</span>`, true)).join("") ||
            emptyLine("check", "Nobody is waiting on your review."),
          asks.length > 7 ? `<a href="${esc(prsHref({ who: "all", quick: "requested" }))}">All ${n(asks.length)}</a>` : "")}
      </div>

      ${groups.length ? `<section class="block">
        <header class="block-head"><h2>${icon("group")}Groups in progress ${help("Pull requests grouped by the change they're for. Progress counts merged PRs out of those still meant to land.")}</h2>
          <a class="link" href="/groups">All groups</a></header>
        <div class="group-cards">${groups
          .map((g) => ({ g, s: groupStats(g, prByRef, store.refsLoading > 0) }))
          .sort((a, b) => Number(a.s.status.label === "Shipped") - Number(b.s.status.label === "Shipped") || b.g.updatedAt.localeCompare(a.g.updatedAt))
          .slice(0, 4)
          .map(({ g }) => groupCard(g))
          .join("")}</div></section>` : ""}

      <section class="block">
        <header class="block-head"><h2>${icon("repo")}By repository ${help("Your open PRs in each tracked repository, and everyone's, with what needs attention.")}</h2>
          <a class="link" href="/repos">Manage</a></header>
        ${repoTable(mine, all, allE.loaded)}
      </section>

      <div class="ov-grid">
        ${card("Waiting longest", "hourglass", "neutral", "Your open PRs by when they were opened, oldest first.",
          [...mine].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, 5)
            .map((p) => mini(p, `<span class="muted small"${tip(`Opened ${ago(p.createdAt)}`)}>${icon("clock")}${age(p.createdAt)} old</span>`)).join("") ||
            emptyLine("check", "No open pull requests."), "")}
        ${card("Merged this week", "merged", "merged", "Your PRs merged in the last 7 days, newest first.",
          !mergedE.loaded ? `<div class="empty small"><span class="spin"></span>Loading…</div>` :
          merged.slice(0, 5).map((p) => mini(p, `<span class="muted small">${ago(p.mergedAt)}</span>`)).join("") ||
            emptyLine("merged", "Nothing merged in the last 7 days."),
          merged.length > 5 ? `<a href="${esc(prsHref({ state: "merged" }))}">All merged</a>` : "")}
      </div>`);
  },
};

function card(title: string, iconName: string, tone: string, helpText: string, body: string, foot: string) {
  return `<section class="card">
    <header class="card-head"><h2><span class="tone-${tone}">${icon(iconName)}</span>${esc(title)} ${help(helpText)}</h2>${foot ? `<span class="card-foot">${foot}</span>` : ""}</header>
    <div class="mini-list">${body}</div>
  </section>`;
}
const emptyLine = (iconName: string, text: string) => `<p class="mini-empty">${icon(iconName, "tone-good")}${esc(text)}</p>`;

// A compact PR line for the overview: title, repo#number, and something on the right.
function mini(p: PR, right: string, showAuthor = false) {
  return `<div class="mini">
    <a class="mini-title" href="${esc(p.url)}" target="_blank" rel="noreferrer"${tip(`${p.title}\n${p.repo}#${p.number}`)}>${esc(p.title)}</a>
    <span class="mini-meta"><span class="muted small">${esc(p.repo.split("/")[1])}#${p.number}${showAuthor ? ` · ${esc(p.author.login)}` : ""}</span></span>
    <span class="mini-right">${right}</span>
  </div>`;
}

// Your open PRs as one bar, split by next step.
function stepBar(prs: PR[]) {
  const by = Map.groupBy(prs, (p) => nextStep(p).key);
  const keys = [...by.keys()].sort((a, b) => (STEPS[a]?.rank ?? 9) - (STEPS[b]?.rank ?? 9));
  return `<section class="block">
    <header class="block-head"><h2>${icon("layers")}Where your pull requests stand ${help("Each open PR of yours by its next step. Click a part to list those PRs.")}</h2></header>
    <div class="bar" role="img" aria-label="${esc(keys.map((k) => `${STEPS[k].name}: ${by.get(k)!.length}`).join(", "))}">
      ${keys.map((k) => `<a class="bar-part bg-${STEPS[k].tone}" style="flex:${by.get(k)!.length}" href="${esc(prsHref({ step: [k] }))}"${tip(`${STEPS[k].name}: ${by.get(k)!.length}\n${STEPS[k].help}`)}></a>`).join("")}
    </div>
    <div class="legend">${keys
      .map((k) => `<a href="${esc(prsHref({ step: [k] }))}"${tip(STEPS[k].help)}><i class="sw bg-${STEPS[k].tone}"></i>${esc(STEPS[k].name)}<b>${n(by.get(k)!.length)}</b></a>`)
      .join("")}</div>
  </section>`;
}

function repoTable(mine: PR[], all: PR[], allLoaded: boolean) {
  const rows = store.tracked.map((t) => {
    const r = t.repo.toLowerCase();
    const m = mine.filter((p) => p.repo.toLowerCase() === r);
    const a = all.filter((p) => p.repo.toLowerCase() === r);
    return { repo: t.repo, mine: m.length, you: m.filter(needsYou).length, failing: m.filter((p) => ciView(p).label === "Failing").length, all: a.length, asks: a.filter((p) => requested(p, store.me)).length };
  }).sort((x, y) => y.you - x.you || y.mine - x.mine || x.repo.localeCompare(y.repo));
  const num = (v: number, tone = "", href = "") => {
    const inner = v ? `<b class="${tone ? `tone-${tone}` : ""}">${n(v)}</b>` : `<span class="muted">0</span>`;
    return href && v ? `<a href="${esc(href)}">${inner}</a>` : inner;
  };
  return `<div class="table-wrap"><table class="table">
    <thead><tr><th>Repository</th><th${tip("Your open PRs")}>Yours</th><th${tip("Your open PRs with something for you to do")}>Needs you</th><th${tip("Your open PRs with failing CI")}>CI failing</th><th${tip("PRs asking for your review")}>Asks you</th><th${tip("Everyone's open PRs")}>Everyone</th></tr></thead>
    <tbody>${rows
      .map((x) => `<tr>
        <td><a class="repo-link" href="${esc(prsHref({ repo: [x.repo] }))}"${tip(`Your pull requests in ${x.repo}`)}>${icon("repo", "dim")}${esc(x.repo)}</a></td>
        <td>${num(x.mine, "", prsHref({ repo: [x.repo] }))}</td>
        <td>${num(x.you, "serious", prsHref({ repo: [x.repo], quick: "you" }))}</td>
        <td>${num(x.failing, "critical", prsHref({ repo: [x.repo], quick: "failing" }))}</td>
        <td>${allLoaded ? num(x.asks, "warning", prsHref({ who: "all", repo: [x.repo], quick: "requested" })) : "…"}</td>
        <td>${allLoaded ? num(x.all, "", prsHref({ who: "all", repo: [x.repo] })) : "…"}</td>
      </tr>`)
      .join("")}</tbody></table></div>`;
}

on("ov-hide", (t) => {
  const f = savedFilters();
  const v = t.dataset.v!;
  saveFilters({ ...f, hide: f.hide.includes(v) ? f.hide.filter((x) => x !== v) : [...f.hide, v] });
  overviewPage.update();
});
