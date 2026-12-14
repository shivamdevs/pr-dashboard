// The repositories being tracked, kept in a JSON file outside the project:
// ~/.config/pr-dashboard/state.json (or $PRDASH_HOME/state.json).
import { mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// `account` is the gh login whose token reads this repository.
export type Tracked = { repo: string; account: string; addedAt: string };
type State = { version: 1; tracked: Tracked[] };

const dir = Bun.env.PRDASH_HOME ?? join(Bun.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "pr-dashboard");
const file = join(dir, "state.json");

// Extra hostnames this dashboard answers to (for example pr.git through
// `alm proxy`), one per line in hosts next to state.json. `prm up` writes it.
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
