// Dialogs and actions that change groups (create, edit, add, remove and reorder pull
// requests, archive, delete) and what a pull request depends on.
import { createGroup, deleteGroup, groupsOf, list, patchGroup, patchNeeds, prByRef, store } from "./data";
import { confirmAction, esc, help, icon, modal, plural, toast } from "./lib";
import { dependencies, dependents, parseRefs, refOf, sameRef, shortRef, type Group, type PR } from "./model";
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

// Open PRs the page knows, latest first.
function openPrs(): PR[] {
  const known = new Map<string, PR>();
  for (const key of ["open:mine", "open:all"] as const) for (const p of list(key).prs) known.set(refOf(p).toLowerCase(), p);
  return [...known.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// A filterable list of PRs to tick, and a box to paste links in.
function prPicker(candidates: PR[], ticked: Set<string>, pasteHelp: string) {
  return `<label class="search"><span class="i-slot">${icon("search")}</span><input type="search" name="filter" placeholder="Filter by title, repo, branch or author" autocomplete="off"></label>
    <div class="pick-list" role="group" aria-label="Pull requests">
      ${candidates
        .map((p) => `<label class="pick-row" data-hay="${esc(`${p.title} ${p.repo} #${p.number} ${p.head} ${p.author.login}`.toLowerCase())}">
          <input type="checkbox" value="${esc(refOf(p))}"${ticked.has(refOf(p).toLowerCase()) ? " checked" : ""}>
          <span class="pick-text"><b>${esc(p.title)}</b><span class="muted small">${esc(refOf(p))} · ${esc(p.head)} · ${esc(p.author.login)}${p.state === "open" ? "" : ` · ${p.state}`}</span></span></label>`)
        .join("") || `<p class="muted pad">No other pull requests loaded.</p>`}
    </div>
    <label class="field"><span>Or paste links or owner/repo#123, one per line ${help(pasteHelp)}</span>
      <textarea name="prs" rows="2" placeholder="https://github.com/acme/api/pull/12"></textarea></label>`;
}
function wirePicker(d: HTMLDialogElement) {
  const filter = d.querySelector<HTMLInputElement>("input[name=filter]")!;
  const count = d.querySelector<HTMLElement>(".picked-count")!;
  const tally = () => {
    const c = d.querySelectorAll(".pick-row input:checked").length;
    count.textContent = c ? `${plural(c, "pull request")} picked` : "";
  };
  filter.focus();
  filter.addEventListener("input", () => {
    const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    for (const row of d.querySelectorAll<HTMLElement>(".pick-row")) row.hidden = !words.every((w) => row.dataset.hay!.includes(w));
  });
  d.querySelector(".pick-list")!.addEventListener("change", tally);
  tally();
}
function pickedPrs() {
  const d = document.getElementById("modal")!;
  const picked = [...d.querySelectorAll<HTMLInputElement>(".pick-row input:checked")].map((i) => i.value);
  const { refs, bad } = parseRefs(d.querySelector<HTMLTextAreaElement>("textarea[name=prs]")!.value);
  return { refs: [...picked, ...refs], bad };
}

// Pick from the open PRs the page knows, or paste links.
export async function addPrsDialog(g: Group) {
  const inGroup = new Set(g.prs.map((r) => r.toLowerCase()));
  const value = await modal({
    title: `Add pull requests to ${g.name}`,
    wide: true,
    body: prPicker(openPrs().filter((p) => !inGroup.has(refOf(p).toLowerCase())), new Set(),
      "Any pull request an account signed in to gh can read, in any state. Merged and closed ones count towards the group's progress."),
    actions: `<span class="muted small picked-count"></span><span class="spacer"></span><button class="btn ghost" value="">Cancel</button><button class="btn primary" value="ok">${icon("plus")}Add</button>`,
    onOpen: wirePicker,
  });
  if (value !== "ok") return;
  const { refs: add, bad } = pickedPrs();
  if (!add.length) return bad.length ? toast(`Not pull request links: ${bad.join(", ")}`) : undefined;
  try {
    await patchGroup(g.id, { add });
    toast(`Added ${plural(add.length, "pull request")}${bad.length ? `; skipped ${bad.join(", ")}` : ""}`);
  } catch (e) {
    fail(e);
  }
}

// What a PR has to wait for: tick PRs to add, untick to remove. The one its branch is
// stacked on is always there, so it's shown but can't be unticked.
export async function dependsOnDialog(p: PR, g?: Group) {
  const ref = refOf(p);
  const now = dependencies(p);
  const stacked = now.filter((d) => d.stacked);
  const mine = new Set(store.needs.filter((x) => sameRef(x.pr, ref)).map((x) => x.on.toLowerCase()));
  const inGroup = new Set((g ? [g] : groupsOf(p)).flatMap((x) => x.prs.map((r) => r.toLowerCase())));
  // Leave out what already waits for this one: that would go round in a circle.
  const not = new Set([ref.toLowerCase(), ...dependents(ref), ...stacked.map((d) => d.ref.toLowerCase())]);
  const known = new Map(openPrs().map((x) => [refOf(x).toLowerCase(), x]));
  for (const r of [...inGroup, ...mine]) {
    const x = prByRef(r);
    if (x) known.set(r, x);
  }
  const near = (x: PR) => (mine.has(refOf(x).toLowerCase()) ? 0 : inGroup.has(refOf(x).toLowerCase()) ? 1 : sameRef(x.repo, p.repo) ? 2 : 3);
  const candidates = [...known.entries()].filter(([k]) => !not.has(k)).map(([, x]) => x).sort((a, b) => near(a) - near(b));
  const shown = new Set(candidates.map((x) => refOf(x).toLowerCase()));
  const value = await modal({
    title: `What does ${ref} depend on?`,
    wide: true,
    body: `<p class="muted">Tick the pull requests that have to merge before this one, in any repository.</p>
      ${stacked.length ? `<p class="stacked-on">${icon("stack")}Already waits for ${stacked.map((d) => `<b>${esc(shortRef(d.ref, p.repo))}</b>`).join(", ")}, which its branch is stacked on.</p>` : ""}
      ${prPicker(candidates, mine, "Any pull request an account signed in to gh can read, in any repository.")}`,
    actions: `<span class="muted small picked-count"></span><span class="spacer"></span><button class="btn ghost" value="">Cancel</button><button class="btn primary" value="ok">${icon("check")}Save</button>`,
    onOpen: wirePicker,
  });
  if (value !== "ok") return;
  const { refs, bad } = pickedPrs();
  const want = new Set(refs.map((r) => r.toLowerCase()));
  const add = refs.filter((r) => !mine.has(r.toLowerCase()));
  // One that couldn't be listed (not loaded) wasn't unticked, so it stays.
  const remove = [...mine].filter((r) => shown.has(r) && !want.has(r));
  const skipped = bad.length ? `; skipped ${bad.join(", ")}` : "";
  if (!add.length && !remove.length) return bad.length ? toast(`Not pull request links: ${bad.join(", ")}`) : undefined;
  try {
    await patchNeeds(ref, { add, remove });
    toast(`Updated what ${ref} depends on${skipped}`, "Undo", () => patchNeeds(ref, { add: remove, remove: add }).catch(fail));
  } catch (e) {
    fail(e);
  }
}

// Move a PR in its group's custom order: a step among the PRs shown beside it (open ones,
// or merged and closed ones), or to just before or after another.
export async function movePr(g: Group, ref: string, to: "top" | "up" | "down" | { before?: string; after?: string }) {
  const isOpen = (r: string) => (prByRef(r)?.state ?? "open") === "open";
  const beside = g.prs.filter((r) => isOpen(r) === isOpen(ref));
  const from = beside.findIndex((r) => sameRef(r, ref));
  if (from < 0) return;
  const rest = beside.toSpliced(from, 1);
  let at: number;
  if (to === "top") at = 0;
  else if (to === "up") at = Math.max(0, from - 1);
  else if (to === "down") at = Math.min(rest.length, from + 1);
  else {
    at = rest.findIndex((r) => sameRef(r, to.before ?? to.after ?? ""));
    if (at < 0) return;
    if (to.after) at++;
  }
  if (at === from) return;
  const moved = rest.toSpliced(at, 0, beside[from]);
  const order = g.prs.map((r) => (isOpen(r) === isOpen(ref) ? moved.shift()! : r));
  await patchGroup(g.id, { order }).catch(fail);
}

export async function removeFromGroup(g: Group, ref: string) {
  try {
    await patchGroup(g.id, { remove: [ref] });
    toast(`Removed ${ref} from ${g.name}`, "Undo", () => patchGroup(g.id, { add: [ref], order: g.prs }).catch(fail));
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
      if (g.archived || g.sort) await patchGroup(back.id, { archived: g.archived, sort: g.sort });
      go(groupUrl(back));
    });
  } catch (e) {
    fail(e);
  }
}
