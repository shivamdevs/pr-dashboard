// Dialogs and actions that change groups: create, edit, add and remove pull requests,
// archive and delete.
import { createGroup, deleteGroup, list, patchGroup, store } from "./data";
import { confirmAction, esc, help, icon, modal, plural, toast } from "./lib";
import { parseRefs, refOf, type Group, type PR } from "./model";
import { go } from "./router";

const groupUrl = (g: Group) => `/groups/${encodeURIComponent(g.id)}`;
const fail = (e: unknown) => toast((e as Error).message);

// Add PRs to an existing group or a new one.
export async function addToGroupDialog(refs: string[], done?: () => void) {
  const groups = store.groups.filter((g) => !g.archived);
  const what = refs.length === 1 ? refs[0] : plural(refs.length, "pull request");
  const value = await modal({
    title: `Add ${what} to a group`,
    body: `<fieldset class="choices">
      <legend class="sr">Group</legend>
      ${groups
        .map((g, i) => `<label class="choice"><input type="radio" name="group" value="${esc(g.id)}" ${i === 0 ? "checked" : ""}>
          ${icon("group")}<span class="choice-name">${esc(g.name)}</span><span class="muted small">${plural(g.prs.length, "PR")}</span></label>`)
        .join("")}
      <label class="choice"><input type="radio" name="group" value="" ${groups.length ? "" : "checked"}>${icon("plus")}<span class="choice-name">New group</span></label>
    </fieldset>
    <label class="field new-name" ${groups.length ? "hidden" : ""}><span>Name of the new group</span>
      <input type="text" name="name" maxlength="120" placeholder="e.g. Billing v2 rollout" autocomplete="off"></label>`,
    actions: `<button class="btn ghost" value="">Cancel</button><button class="btn primary" value="ok">${icon("plus")}Add</button>`,
    onOpen: (d) => {
      const nameField = d.querySelector<HTMLElement>(".new-name")!;
      const sync = () => {
        const isNew = d.querySelector<HTMLInputElement>("input[name=group]:checked")?.value === "";
        nameField.hidden = !isNew;
        if (isNew) d.querySelector<HTMLInputElement>("input[name=name]")!.focus();
      };
      d.querySelector("fieldset")!.addEventListener("change", sync);
      sync();
    },
  });
  if (value !== "ok") return;
  const d = document.getElementById("modal")!;
  const id = d.querySelector<HTMLInputElement>("input[name=group]:checked")?.value ?? "";
  const name = d.querySelector<HTMLInputElement>("input[name=name]")?.value.trim() ?? "";
  try {
    let g: Group;
    if (id) g = await patchGroup(id, { add: refs });
    else {
      if (!name) return toast("Give the new group a name");
      g = await createGroup(name, "", refs);
    }
    done?.();
    toast(`Added ${what} to ${g.name}`, "Open group", () => go(groupUrl(g)));
  } catch (e) {
    fail(e);
  }
}

// A new group, maybe with PRs already chosen (from a suggestion or a selection).
export async function newGroupDialog(o: { name?: string; refs?: string[] } = {}) {
  const value = await modal({
    title: "New group",
    body: `<p class="muted">A group follows one change across repositories: say, an API PR, the web PR that uses it and the docs PR. ${help("Groups are saved in ~/.config/pr-dashboard/state.json. They keep merged and closed PRs, so the group shows how far the change has got.")}</p>
      <label class="field"><span>Name</span>
<input type="text" name="name" maxlength="120" required value="${esc(o.name ?? "")}" placeholder="e.g. Billing v2 rollout" autocomplete="off"></label>
      <label class="field"><span>Description <span class="muted">(optional)</span></span>
<textarea name="description" rows="2" maxlength="2000" placeholder="What the change is for, links to the ticket or doc"></textarea></label>
      <label class="field"><span>Pull requests <span class="muted">(optional; links or owner/repo#123, one per line)</span></span>
        <textarea name="prs" rows="4" placeholder="https://github.com/acme/api/pull/12&#10;acme/web#40">${esc((o.refs ?? []).join("\n"))}</textarea></label>`,
    actions: `<button class="btn ghost" value="" formnovalidate>Cancel</button><button class="btn primary" value="ok">${icon("plus")}Create group</button>`,
    onOpen: (d) => d.querySelector<HTMLInputElement>("input[name=name]")!.focus(),
  });
  if (value !== "ok") return;
  const d = document.getElementById("modal")!;
  const name = d.querySelector<HTMLInputElement>("input[name=name]")!.value.trim();
  const description = d.querySelector<HTMLTextAreaElement>("textarea[name=description]")!.value.trim();
  const { refs, bad } = parseRefs(d.querySelector<HTMLTextAreaElement>("textarea[name=prs]")!.value);
  if (!name) return toast("Give the group a name");
  try {
    const g = await createGroup(name, description, refs);
    go(groupUrl(g));
    toast(bad.length ? `Created ${g.name}; skipped ${bad.join(", ")}` : `Created ${g.name}`);
  } catch (e) {
    fail(e);
  }
}

export async function editGroupDialog(g: Group) {
  const value = await modal({
    title: "Edit group",
    body: `<label class="field"><span>Name</span>
<input type="text" name="name" maxlength="120" required value="${esc(g.name)}" autocomplete="off"></label>
      <label class="field"><span>Description</span>
<textarea name="description" rows="3" maxlength="2000">${esc(g.description)}</textarea></label>`,
    actions: `<button class="btn ghost" value="" formnovalidate>Cancel</button><button class="btn primary" value="ok">${icon("check")}Save</button>`,
    onOpen: (d) => d.querySelector<HTMLInputElement>("input[name=name]")!.select(),
  });
  if (value !== "ok") return;
  const d = document.getElementById("modal")!;
  const name = d.querySelector<HTMLInputElement>("input[name=name]")!.value.trim();
  const description = d.querySelector<HTMLTextAreaElement>("textarea[name=description]")!.value.trim();
  if (!name) return toast("Give the group a name");
  await patchGroup(g.id, { name, description }).catch(fail);
}

// Pick from the open PRs the page knows, or paste links.
export async function addPrsDialog(g: Group) {
  const inGroup = new Set(g.prs.map((r) => r.toLowerCase()));
  const known = new Map<string, PR>();
  for (const key of ["open:mine", "open:all"] as const) for (const p of list(key).prs) known.set(p.id, p);
  const candidates = [...known.values()]
    .filter((p) => !inGroup.has(refOf(p).toLowerCase()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const value = await modal({
    title: `Add pull requests to ${g.name}`,
    wide: true,
    body: `<label class="search"><span class="i-slot">${icon("search")}</span><input type="search" name="filter" placeholder="Filter open pull requests by title, repo, branch or author" autocomplete="off"></label>
      <div class="pick-list" role="group" aria-label="Open pull requests">
        ${candidates
          .map((p) => `<label class="pick-row" data-hay="${esc(`${p.title} ${p.repo} #${p.number} ${p.head} ${p.author.login}`.toLowerCase())}">
            <input type="checkbox" value="${esc(refOf(p))}">
            <span class="pick-text"><b>${esc(p.title)}</b><span class="muted small">${esc(refOf(p))} · ${esc(p.head)} · ${esc(p.author.login)}</span></span></label>`)
          .join("") || `<p class="muted pad">No other open pull requests loaded.</p>`}
      </div>
      <label class="field"><span>Or paste links or owner/repo#123, one per line ${help("Any pull request an account signed in to gh can read, in any state. Merged and closed ones count towards the group's progress.")}</span>
        <textarea name="prs" rows="2" placeholder="https://github.com/acme/api/pull/12"></textarea></label>`,
    actions: `<span class="muted small picked-count"></span><span class="spacer"></span><button class="btn ghost" value="">Cancel</button><button class="btn primary" value="ok">${icon("plus")}Add</button>`,
    onOpen: (d) => {
      const filter = d.querySelector<HTMLInputElement>("input[name=filter]")!;
      const count = d.querySelector<HTMLElement>(".picked-count")!;
      filter.focus();
      filter.addEventListener("input", () => {
        const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
        for (const row of d.querySelectorAll<HTMLElement>(".pick-row")) row.hidden = !words.every((w) => row.dataset.hay!.includes(w));
      });
      d.querySelector(".pick-list")!.addEventListener("change", () => {
        const c = d.querySelectorAll(".pick-row input:checked").length;
        count.textContent = c ? `${plural(c, "pull request")} picked` : "";
      });
    },
  });
  if (value !== "ok") return;
  const d = document.getElementById("modal")!;
  const picked = [...d.querySelectorAll<HTMLInputElement>(".pick-row input:checked")].map((i) => i.value);
  const { refs, bad } = parseRefs(d.querySelector<HTMLTextAreaElement>("textarea[name=prs]")!.value);
  const add = [...picked, ...refs];
  if (!add.length) return bad.length ? toast(`Not pull request links: ${bad.join(", ")}`) : undefined;
  try {
    await patchGroup(g.id, { add });
    toast(`Added ${plural(add.length, "pull request")}${bad.length ? `; skipped ${bad.join(", ")}` : ""}`);
  } catch (e) {
    fail(e);
  }
}

export async function removeFromGroup(g: Group, ref: string) {
  try {
    await patchGroup(g.id, { remove: [ref] });
    toast(`Removed ${ref} from ${g.name}`, "Undo", () => patchGroup(g.id, { add: [ref] }).catch(fail));
  } catch (e) {
    fail(e);
  }
}

export async function setArchived(g: Group, archived: boolean) {
  try {
    await patchGroup(g.id, { archived });
    toast(archived ? `Archived ${g.name}` : `${g.name} is active again`, "Undo", () => patchGroup(g.id, { archived: !archived }).catch(fail));
  } catch (e) {
    fail(e);
  }
}

export async function deleteGroupFlow(g: Group) {
  const ok = await confirmAction({
    title: `Delete the group ${g.name}?`,
    body: `The group and its list of ${plural(g.prs.length, "pull request")} go. The pull requests themselves stay as they are on GitHub. To keep it out of the way instead, archive it.`,
    action: "Delete group",
  });
  if (!ok) return;
  try {
    await deleteGroup(g.id);
    go("/groups");
    toast(`Deleted ${g.name}`, "Undo", async () => {
      const back = await createGroup(g.name, g.description, g.prs);
      if (g.archived) await patchGroup(back.id, { archived: true });
      go(groupUrl(back));
    });
  } catch (e) {
    fail(e);
  }
}
