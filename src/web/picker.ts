// The "Add repositories" dialog: pick an account, then an owner (you, an org, or repos
// shared with you), then tick repositories; or add one by name.
import { loadList, store } from "./data";
import { ago, api, avatar, el, esc, icon, n, on, plural, toast } from "./lib";
import type { Owner, Repo } from "./model";

const picker = {
  account: "",
  owners: [] as Owner[],
  owner: null as Owner | null,
  repos: [] as Repo[],
  filter: "",
  selected: new Set<string>(),
  loading: false,
  error: "",
  status: "",
};
const dialog = () => el<HTMLDialogElement>("picker");
const reloadAll = () => {
  for (const key of store.lists.keys()) loadList(key, true);
};

export async function openPicker() {
  picker.selected.clear();
  picker.status = "";
  picker.filter = "";
  el<HTMLInputElement>("picker-filter").value = "";
  const sel = el<HTMLSelectElement>("picker-account");
  sel.innerHTML = store.accounts.map((a) => `<option value="${esc(a.login)}">${esc(a.login)}${a.active ? " (active)" : ""}</option>`).join("");
  picker.account ||= store.accounts.find((a) => a.active)?.login ?? store.accounts[0]?.login ?? "";
  sel.value = picker.account;
  dialog().showModal();
  await loadOwners();
}

async function loadOwners() {
  picker.owners = [];
  picker.repos = [];
  picker.error = "";
  picker.loading = true;
  render();
  try {
    picker.owners = (await api(`/api/owners?account=${encodeURIComponent(picker.account)}`)).owners;
    const keep = picker.owner && picker.owners.find((o) => o.kind === picker.owner!.kind && o.login === picker.owner!.login);
    await loadRepos(keep || picker.owners[0]);
  } catch (e) {
    picker.error = (e as Error).message;
    picker.loading = false;
    render();
  }
}

async function loadRepos(owner: Owner) {
  picker.owner = owner;
  picker.repos = [];
  picker.error = "";
  picker.loading = true;
  render();
  try {
    const q = new URLSearchParams({ account: picker.account, kind: owner.kind, owner: owner.login });
    picker.repos = (await api(`/api/repos?${q}`)).repos;
  } catch (e) {
    picker.error = (e as Error).message;
  }
  picker.loading = false;
  render();
}

function render() {
  el("picker-owners").innerHTML = picker.owners
    .map((o) => {
      const on = picker.owner?.kind === o.kind && picker.owner?.login === o.login;
      const label = o.kind === "shared" ? "Shared with you" : o.login;
      return `<button type="button" class="owner-item${on ? " on" : ""}" data-action="pick-owner" data-kind="${o.kind}" data-login="${esc(o.login)}">
        ${o.kind === "shared" ? `<span class="av">${icon("users")}</span>` : avatar(o.avatar, o.login, "", "")}<span>${esc(label)}</span>
        <span class="muted small">${o.kind === "user" ? "you" : o.kind === "org" ? "org" : ""}</span></button>`;
    })
    .join("");

  const known = new Set(store.tracked.map((t) => t.repo.toLowerCase()));
  const f = picker.filter.trim().toLowerCase();
  const repos = picker.repos.filter((r) => !f || r.name.toLowerCase().includes(f) || (r.description ?? "").toLowerCase().includes(f));
  const box = el("picker-repos");
  if (picker.loading) box.innerHTML = `<div class="empty small"><span class="spin"></span>Loading…</div>`;
  else if (picker.error) box.innerHTML = `<div class="alert">${icon("conflict")}<div>${esc(picker.error)}</div></div>`;
  else if (!repos.length) box.innerHTML = `<div class="empty small">No repositories${f ? " match" : ""}.</div>`;
  else
    box.innerHTML = repos
      .map((r) => {
        const has = known.has(r.name.toLowerCase());
        const checked = has || picker.selected.has(r.name);
        return `<label class="repo-pick${has ? " has" : ""}">
          <input type="checkbox" data-repo="${esc(r.name)}" ${checked ? "checked" : ""} ${has ? "disabled" : ""}>
          <span class="repo-pick-text">
            <span><b>${esc(r.name)}</b>${r.private ? ` <span class="chip">Private</span>` : ""}${r.archived ? ` <span class="chip">Archived</span>` : ""}${r.fork ? ` <span class="chip">Fork</span>` : ""}${has ? ` <span class="chip on">Tracked</span>` : ""}</span>
            ${r.description ? `<span class="muted small">${esc(r.description)}</span>` : ""}
          </span>
          <span class="muted small">${ago(r.pushedAt)}</span>
        </label>`;
      })
      .join("");

  const count = picker.selected.size;
  const add = el<HTMLButtonElement>("picker-add");
  add.disabled = count === 0;
  add.innerHTML = `${icon("plus")}${count ? `Add ${plural(count, "repository", "repositories")}` : "Add"}`;
  el("picker-status").textContent = picker.status || (picker.repos.length ? `${n(picker.repos.length)} repositories` : "");
}

async function addSelected() {
  const repos = [...picker.selected].map((repo) => ({ repo, account: picker.account }));
  if (!repos.length) return;
  store.tracked = (await api("/api/tracked", { method: "POST", body: { repos } })).tracked;
  dialog().close();
  toast(`Tracking ${plural(repos.length, "more repository", "more repositories")}`);
  reloadAll();
}

async function addByName() {
  const input = el<HTMLInputElement>("picker-name");
  const name = input.value.trim();
  if (!name) return;
  picker.status = "Checking…";
  render();
  try {
    const { repo } = await api(`/api/repo?account=${encodeURIComponent(picker.account)}&name=${encodeURIComponent(name)}`);
    store.tracked = (await api("/api/tracked", { method: "POST", body: { repos: [{ repo: repo.name, account: picker.account }] } })).tracked;
    picker.status = `Tracking ${repo.name}`;
    input.value = "";
    reloadAll();
  } catch (e) {
    picker.status = (e as Error).message;
  }
  render();
}

on("pick-owner", (t) => {
  const o = picker.owners.find((x) => x.kind === t.dataset.kind && x.login === t.dataset.login);
  if (o) loadRepos(o);
});
on("add-selected", () => addSelected().catch((e) => { picker.status = e.message; render(); }));
on("add-by-name", () => addByName());

export function wirePicker() {
  el("picker-repos").addEventListener("change", (ev) => {
    const box = ev.target as HTMLInputElement;
    const repo = box.dataset.repo;
    if (!repo) return;
    box.checked ? picker.selected.add(repo) : picker.selected.delete(repo);
    render();
  });
  el("picker-account").addEventListener("change", (ev) => {
    picker.account = (ev.target as HTMLSelectElement).value;
    picker.selected.clear();
    loadOwners();
  });
  el("picker-filter").addEventListener("input", (ev) => {
    picker.filter = (ev.target as HTMLInputElement).value;
    render();
  });
  el("picker-name").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      addByName();
    }
  });
}
