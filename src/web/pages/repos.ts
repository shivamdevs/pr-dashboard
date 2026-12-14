// /repos: the tracked repositories, which account reads each, and adding or removing them.
import { list, loadList, store, want } from "../data";
import { prsHref } from "../filters";
import { ago, api, avatar, confirmAction, el, esc, help, icon, n, on, plural, tip, toast, setHtml } from "../lib";
import { ciView, needsYou } from "../model";
import { openPicker } from "../picker";

export const reposPage = {
  title: () => "Repositories",
  mount: () => {
    if (new URLSearchParams(location.search).has("add")) {
      history.replaceState(null, "", "/repos");
      queueMicrotask(openPicker);
    }
    return `<header class="page-head">
      <div><h1>${icon("repo")}Repositories ${help("The repositories whose pull requests the dashboard follows. Each is read with one gh account's token; the token stays on this machine.")}</h1>
      <p class="sub" id="repos-sub"></p></div>
      <div class="actions"><button class="btn primary" data-action="open-picker">${icon("plus")}Add repositories</button></div>
    </header>
    <div id="repos"></div>`;
  },

  update() {
    const mine = want("open:mine");
    const all = want("open:all");
    const box = el("repos");
    el("repos-sub").textContent = store.tracked.length ? `${plural(store.tracked.length, "repository", "repositories")} tracked` : "";
    if (!store.tracked.length) {
      setHtml(box, `<div class="empty">${icon("repo", "big")}<h2>No repositories yet</h2><p>Pick the repositories to watch, from any gh account.</p>
        <button class="btn primary" data-action="open-picker">${icon("plus")}Add repositories</button></div>`);
      return;
    }
    const active = store.accounts.find((a) => a.active)?.login;
    const byOwner = Map.groupBy(store.tracked, (t) => t.repo.split("/")[0]);
    setHtml(box, [...byOwner]
      .map(([owner, items]) => `<section class="group">
        <header class="group-head"><a class="group-name" href="https://github.com/${esc(owner)}" target="_blank" rel="noreferrer"${tip(`${owner} on GitHub`)}>${avatar(`https://github.com/${owner}.png?size=48`, owner, "", "")}<span>${esc(owner)}</span></a><span class="count">${n(items.length)}</span></header>
        <div class="table-wrap"><table class="table repos-table">
          <thead><tr><th>Repository</th><th${tip("The gh account whose token reads it")}>Read as</th><th${tip("Your open PRs")}>Yours</th><th${tip("Your open PRs with something for you to do")}>Needs you</th><th${tip("Your open PRs with failing CI")}>CI failing</th><th${tip("Everyone's open PRs")}>Everyone</th><th>Added</th><th><span class="sr">Actions</span></th></tr></thead>
          <tbody>${items
            .map((t) => {
              const r = t.repo.toLowerCase();
              const m = mine.prs.filter((p) => p.repo.toLowerCase() === r);
              const a = all.prs.filter((p) => p.repo.toLowerCase() === r);
              const num = (v: number, tone: string, href: string) => (v ? `<a href="${esc(href)}"><b class="${tone ? `tone-${tone}` : ""}">${n(v)}</b></a>` : `<span class="muted">0</span>`);
              return `<tr>
                <td><a class="repo-link" href="${esc(prsHref({ repo: [t.repo] }))}"${tip(`Pull requests in ${t.repo}`)}>${icon("repo", "dim")}${esc(t.repo.split("/")[1])}</a></td>
                <td><span class="acct-chip${t.account === active ? "" : " other"}"${tip(t.account === active ? `${t.account} (gh's active account)` : t.account)}>${avatar(`https://github.com/${t.account}.png?size=48`, t.account, "", "")}${esc(t.account)}</span></td>
                <td>${num(m.length, "", prsHref({ repo: [t.repo] }))}</td>
                <td>${num(m.filter(needsYou).length, "serious", prsHref({ repo: [t.repo], quick: "you" }))}</td>
                <td>${num(m.filter((p) => ciView(p).label === "Failing").length, "critical", prsHref({ repo: [t.repo], quick: "failing" }))}</td>
                <td>${all.loaded ? num(a.length, "", prsHref({ who: "all", repo: [t.repo] })) : "…"}</td>
                <td class="muted small">${ago(t.addedAt)}</td>
                <td class="row-tools">
                  <a class="icon-btn" href="https://github.com/${esc(t.repo)}/pulls" target="_blank" rel="noreferrer"${tip(`Pull requests on GitHub`, true)}>${icon("github")}</a>
                  <button class="icon-btn danger" data-action="untrack" data-repo="${esc(t.repo)}"${tip(`Stop tracking ${t.repo}…`, true)}>${icon("trash")}</button>
                </td>
              </tr>`;
            })
            .join("")}</tbody></table></div>
      </section>`)
      .join(""));
  },
};

async function untrack(repo: string) {
  const prs = list("open:all").prs.filter((p) => p.repo === repo).length || list("open:mine").prs.filter((p) => p.repo === repo).length;
  const ok = await confirmAction({
    title: `Stop tracking ${repo}?`,
    body: `${prs ? `Its ${plural(prs, "open pull request")} will leave the dashboard. ` : ""}Groups keep their pull requests from it. Nothing changes on GitHub, and you can add it back.`,
    action: "Stop tracking",
  });
  if (!ok) return;
  const before = store.tracked.find((t) => t.repo === repo);
  store.tracked = (await api("/api/tracked", { method: "DELETE", body: { repo } })).tracked;
  for (const key of store.lists.keys()) {
    const e = list(key);
    e.prs = e.prs.filter((p) => p.repo !== repo);
  }
  for (const key of store.lists.keys()) loadList(key, true);
  if (before)
    toast(`Stopped tracking ${repo}`, "Undo", async () => {
      store.tracked = (await api("/api/tracked", { method: "POST", body: { repos: [before] } })).tracked;
      for (const key of store.lists.keys()) loadList(key, true);
    });
}

on("untrack", (t) => untrack(t.dataset.repo!).catch((e) => toast(e.message)));
on("open-picker", () => openPicker());
