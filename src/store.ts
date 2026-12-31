// The repositories being tracked and the groups of pull requests, kept in a JSON file outside the project:
// ~/.config/pr-dashboard/state.json (or $PRDASH_HOME/state.json).
import { mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// `account` is the gh login whose token reads this repository.
export type Tracked = { repo: string; account: string; addedAt: string };
// A group: pull requests made for one change, often across repositories. `prs` holds
// `owner/repo#number` references, so merged and closed ones stay in it.
export type Group = {
  id: string;
  name: string;
  description: string;
  prs: string[];
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  /** How its page orders the PRs; "custom" is the order of `prs`. Unset: the page picks. */
  sort?: string;
};
// `pr` should merge after `on` (both owner/repo#number), whatever groups they're in.
// Stacks aren't kept here: they show in the PRs' branches.
export type Need = { pr: string; on: string };
type State = { version: 1; tracked: Tracked[]; groups?: Group[]; needs?: Need[] };

const dir = Bun.env.PRDASH_HOME ?? join(Bun.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "pr-dashboard");
const file = join(dir, "state.json");

// Extra hostnames this dashboard answers to (for example a name from a local
// proxy, like pr.git), one per line in hosts next to state.json. `prm up` adds its name.
export const hostsFile = join(dir, "hosts");

let state: State | null = null;

async function load(): Promise<State> {
  if (state) return state;
  const f = Bun.file(file);
  state = (await f.exists()) ? ((await f.json()) as State) : { version: 1, tracked: [] };
  return state;
}

async function save(next: State) {
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.tmp`;
  await Bun.write(tmp, JSON.stringify(next, null, 2) + "\n");
  await rename(tmp, file);
  state = next;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function tracked(): Promise<Tracked[]> {
  return (await load()).tracked;
}

export async function track(items: { repo: string; account: string }[]): Promise<Tracked[]> {
  const s = await load();
  const list = [...s.tracked];
  for (const { repo, account } of items) {
    const at = list.findIndex((t) => same(t.repo, repo));
    const entry = { repo, account, addedAt: at >= 0 ? list[at].addedAt : new Date().toISOString() };
    if (at >= 0) list[at] = entry;
    else list.push(entry);
  }
  list.sort((a, b) => a.repo.localeCompare(b.repo, undefined, { sensitivity: "base" }));
  await save({ ...s, tracked: list });
  return list;
}

export async function untrack(repo: string): Promise<Tracked[]> {
  const s = await load();
  const list = s.tracked.filter((t) => !same(t.repo, repo));
  await save({ ...s, tracked: list });
  return list;
}

export const stateFile = file;

// ---------------------------------------------------------------- groups --

export async function groups(): Promise<Group[]> {
  return (await load()).groups ?? [];
}

const slug = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "group";

function uniqueRefs(refs: string[]): string[] {
  const seen = new Set<string>();
  return refs.filter((r) => {
    const key = r.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function createGroup(g: { name: string; description?: string; prs?: string[] }): Promise<Group> {
  const s = await load();
  const list = s.groups ?? [];
  let id = slug(g.name);
  while (list.some((x) => x.id === id)) id = `${slug(g.name)}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const group: Group = { id, name: g.name, description: g.description ?? "", prs: uniqueRefs(g.prs ?? []), createdAt: now, updatedAt: now, archived: false };
  await save({ ...s, groups: [...list, group] });
  return group;
}

export type GroupPatch = {
  name?: string; description?: string; archived?: boolean; add?: string[]; remove?: string[];
  /** The group's PRs in a new order; any left out follow, as they were. */
  order?: string[];
  sort?: string;
};

export async function updateGroup(id: string, patch: GroupPatch): Promise<Group | null> {
  const s = await load();
  const list = s.groups ?? [];
  const at = list.findIndex((g) => g.id === id);
  if (at < 0) return null;
  const g = list[at];
  const drop = new Set((patch.remove ?? []).map((r) => r.toLowerCase()));
  const all = uniqueRefs([...g.prs, ...(patch.add ?? [])]).filter((r) => !drop.has(r.toLowerCase()));
  const first = uniqueRefs(patch.order ?? []).flatMap((r) => all.find((x) => same(x, r)) ?? []);
  const { sort, ...content } = patch;
  const next: Group = {
    ...g,
    name: patch.name ?? g.name,
    description: patch.description ?? g.description,
    archived: patch.archived ?? g.archived,
    prs: uniqueRefs([...first, ...all]),
    ...(sort ? { sort } : {}),
    // Looking at it another way doesn't count as changing it.
    updatedAt: Object.values(content).some((v) => v !== undefined) ? new Date().toISOString() : g.updatedAt,
  };
  await save({ ...s, groups: list.with(at, next) });
  return next;
}

export async function deleteGroup(id: string): Promise<boolean> {
  const s = await load();
  const list = s.groups ?? [];
  if (!list.some((g) => g.id === id)) return false;
  await save({ ...s, groups: list.filter((g) => g.id !== id) });
  return true;
}

// ---------------------------------------------------------- dependencies --

export async function needs(): Promise<Need[]> {
  return (await load()).needs ?? [];
}

export async function changeNeeds(pr: string, patch: { add?: string[]; remove?: string[] }): Promise<Need[]> {
  const s = await load();
  const drop = new Set((patch.remove ?? []).map((r) => r.toLowerCase()));
  const list = (s.needs ?? []).filter((n) => !(same(n.pr, pr) && drop.has(n.on.toLowerCase())));
  for (const on of uniqueRefs(patch.add ?? [])) {
    if (!same(on, pr) && !list.some((n) => same(n.pr, pr) && same(n.on, on))) list.push({ pr, on });
  }
  await save({ ...s, needs: list });
  return list;
}
