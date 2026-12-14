// Everything loaded from the server, kept in one place. Each list of pull requests
// (open/merged/closed × mine/everyone) is loaded on first use, kept in the browser so
// the page paints at once next time, and reloaded when it gets old.
import { api } from "./lib";
import { refOf, type Account, type Group, type PR, type Tracked } from "./model";

export type ListKey = `${"open" | "merged" | "closed"}:${"mine" | "all"}`;
export type ListEntry = {
  prs: PR[];
  errors: { account: string; repos: string[]; message: string }[];
  fetchedAt: string | null;
  loading: boolean;
  loaded: boolean;
  request: number;
  /** When a load last started; a failed load isn't retried for a minute. */
  triedAt: number;
};

export const store = {
  accounts: [] as Account[],
  tracked: [] as Tracked[],
  me: [] as string[],
  groups: [] as Group[],
  groupsLoaded: false,
  lists: new Map<ListKey, ListEntry>(),
  /** PRs looked up by reference (lowercase owner/repo#n), for groups. */
  refs: new Map<string, PR>(),
  missing: new Map<string, string>(),
  refsLoading: 0,
};

// Changes are drawn once, after the code that made them finishes (a render may itself
// start a load).
let draw = () => {};
let queued = false;
function changed() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    draw();
  });
}
export const onChange = (fn: () => void) => (draw = fn);

const saved = localStorage;
function readSnap<T>(key: string): T | null {
  try {
    return JSON.parse(saved.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function writeSnap(key: string, value: unknown) {
  try {
    saved.setItem(key, JSON.stringify(value));
  } catch {} // Over the storage quota: the page still works, it just paints later.
}

export const isMine = (p: PR) => store.me.some((m) => m.toLowerCase() === p.author.login.toLowerCase());

// --------------------------------------------------------------- PR lists --

export function list(key: ListKey): ListEntry {
  let e = store.lists.get(key);
  if (!e) {
    const snap = readSnap<{ prs: PR[]; fetchedAt: string; me?: string[]; tracked?: Tracked[] }>(`snap:${key}`);
    e = { prs: snap?.prs ?? [], errors: [], fetchedAt: snap?.fetchedAt ?? null, loading: false, loaded: !!snap, request: 0, triedAt: 0 };
    if (snap?.me?.length && !store.me.length) store.me = snap.me;
    if (snap?.tracked && !store.tracked.length) store.tracked = snap.tracked;
    store.lists.set(key, e);
  }
  return e;
}

// Load a list unless it's fresh enough or already on its way.
export function want(key: ListKey) {
  const e = list(key);
  if (e.loading) return e;
  const age = e.fetchedAt ? Date.now() - new Date(e.fetchedAt).getTime() : Infinity;
  if (!e.triedAt) loadList(key);
  else if (age > 60_000 && Date.now() - e.triedAt > 60_000) loadList(key, true);
  return e;
}

export async function loadList(key: ListKey, fresh = false) {
  const e = list(key);
  const mine = ++e.request;
  e.loading = true;
  e.triedAt = Date.now();
  changed();
  const [state, who] = key.split(":");
  let stale = false;
  try {
    const r = await api(`/api/prs?state=${state}&who=${who}${fresh ? "&fresh=1" : ""}`);
    if (mine !== e.request) return;
    Object.assign(e, { prs: r.prs, errors: r.errors, fetchedAt: r.fetchedAt });
    store.me = r.me;
    store.tracked = r.tracked;
    writeSnap(`snap:${key}`, { prs: r.prs, fetchedAt: r.fetchedAt, me: r.me, tracked: r.tracked });
    // The server answers from its cache first; an old answer means ask for a new one.
    stale = !fresh && Date.now() - new Date(r.fetchedAt).getTime() > 60_000;
  } catch (err) {
    if (mine !== e.request) return;
    e.errors = [{ account: "", repos: [], message: (err as Error).message }];
  }
  e.loading = false;
  e.loaded = true;
  changed();
  if (stale) loadList(key, true);
}

export const anyLoading = () => [...store.lists.values()].some((e) => e.loading) || store.refsLoading > 0;
export function lastFetched(): string | null {
  const times = [...store.lists.values()].map((e) => e.fetchedAt).filter(Boolean) as string[];
  return times.sort().at(-1) ?? null;
}

// Every PR the page knows about, by id, for the row menus.
export function prById(id: string | undefined): PR | undefined {
  if (!id) return;
  for (const e of store.lists.values()) {
    const p = e.prs.find((x) => x.id === id);
    if (p) return p;
  }
  for (const p of store.refs.values()) if (p.id === id) return p;
}

// ---------------------------------------------------------------- groups --

{
  const snap = readSnap<Group[]>("snap:groups");
  if (snap) store.groups = snap;
  const refs = readSnap<PR[]>("snap:refs");
  for (const p of refs ?? []) store.refs.set(refOf(p).toLowerCase(), p);
}

export async function loadGroups() {
  try {
    setGroups((await api("/api/groups")).groups);
  } catch (e) {
    console.error(e);
  }
}
function setGroups(groups: Group[]) {
  store.groups = groups;
  store.groupsLoaded = true;
  writeSnap("snap:groups", groups);
  changed();
}

export const groupById = (id: string) => store.groups.find((g) => g.id === id);
export const groupsOf = (p: PR) => {
  const ref = refOf(p).toLowerCase();
  return store.groups.filter((g) => g.prs.some((r) => r.toLowerCase() === ref));
};

export async function createGroup(name: string, description: string, prs: string[]): Promise<Group> {
  const r = await api("/api/groups", { method: "POST", body: { name, description, prs } });
  setGroups(r.groups);
  return r.group;
}
export async function patchGroup(id: string, patch: Partial<Pick<Group, "name" | "description" | "archived">> & { add?: string[]; remove?: string[] }) {
  const r = await api(`/api/groups/${encodeURIComponent(id)}`, { method: "PATCH", body: patch });
  setGroups(r.groups);
  return r.group as Group;
}
export async function deleteGroup(id: string) {
  setGroups((await api(`/api/groups/${encodeURIComponent(id)}`, { method: "DELETE", body: {} })).groups);
}

// A group's PR, from a lookup by reference, or else from any list that has it.
export function prByRef(ref: string): PR | undefined {
  const key = ref.toLowerCase();
  let best = store.refs.get(key);
  for (const e of store.lists.values()) {
    const p = e.prs.find((x) => refOf(x).toLowerCase() === key);
    if (p && (!best || p.updatedAt > best.updatedAt)) best = p;
  }
  return best;
}

const refsAt = new Map<string, number>();
// Look up PRs by reference (merged and closed ones included), at most once a minute each.
export async function loadRefs(refs: string[], fresh = false) {
  const wanted = [...new Set(refs.map((r) => r.toLowerCase()))].filter((r) => fresh || Date.now() - (refsAt.get(r) ?? 0) > 60_000);
  if (!wanted.length) return;
  for (const r of wanted) refsAt.set(r, Date.now());
  store.refsLoading++;
  changed();
  try {
    for (let i = 0; i < wanted.length; i += 100) {
      const chunk = wanted.slice(i, i + 100);
      const original = chunk.map((r) => refs.find((x) => x.toLowerCase() === r) ?? r);
      const res = await api(`/api/prs/refs?refs=${encodeURIComponent(original.join(","))}${fresh ? "&fresh=1" : ""}`);
      for (const p of res.prs as PR[]) {
        store.refs.set(refOf(p).toLowerCase(), p);
        store.missing.delete(refOf(p).toLowerCase());
      }
      for (const m of res.missing as { ref: string; message: string }[]) store.missing.set(m.ref.toLowerCase(), m.message);
    }
    writeSnap("snap:refs", [...store.refs.values()].slice(-300));
  } catch (e) {
    for (const r of wanted) store.missing.set(r, (e as Error).message);
  }
  store.refsLoading--;
  changed();
}

export async function loadAccounts() {
  try {
    store.accounts = (await api("/api/accounts")).accounts;
    if (!store.me.length) store.me = store.accounts.filter((a) => a.ok).map((a) => a.login);
    changed();
  } catch (e) {
    console.error(e);
  }
}

// Reload whatever has been looked at, from GitHub rather than the server's cache.
export function refreshAll() {
  for (const key of store.lists.keys()) loadList(key, true);
  loadGroups().then(() => loadRefs(store.groups.flatMap((g) => g.prs), true));
}
