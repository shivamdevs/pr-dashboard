// Everything loaded from the server, kept in one place. Each list of pull requests
// (open/merged/closed × mine/everyone) is loaded on first use, kept in the browser so
// the page paints at once next time, and reloaded when it gets old.
//
// A list arrives in about a second with the details the server has; the details it lacks
// (review, CI, threads, merge state) come after, a few PRs a request, what's on screen
// first, and each batch is drawn as it lands.
import { api } from "./lib";
import { linkPrs, refOf, useLinks, type Account, type Group, type Links, type Need, type PR, type Tracked } from "./model";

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
  /** Dependencies added by hand; stacks are read from the PRs' branches. */
  needs: [] as Need[],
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
let links: Links | null = null; // what depends on what, worked out again after a change
function changed() {
  links = null;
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
    links = null;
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
    // Keep details already in the browser where the server has none yet (it restarted).
    const known = new Map(e.prs.map((p) => [p.id, p]));
    const prs = (r.prs as PR[]).map((p) => {
      const had = known.get(p.id);
      return p.partial && had && !had.partial ? { ...had, ...listedFields(p), detail: "stale" as const } : p;
    });
    Object.assign(e, { prs, errors: r.errors, fetchedAt: r.fetchedAt });
    store.me = r.me;
    store.tracked = r.tracked;
    saveSoon();
    need(prs.filter((p) => p.detail !== "fresh"));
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

// A list's own fields, laid over older details.
const listedFields = (p: PR) => ({
  title: p.title, draft: p.draft, state: p.state, author: p.author, updatedAt: p.updatedAt, mergedAt: p.mergedAt,
  closedAt: p.closedAt, base: p.base, head: p.head, headRepo: p.headRepo, additions: p.additions, deletions: p.deletions,
  files: p.files, labels: p.labels,
});

// Snapshots are written a moment after the last change, not on every batch.
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    for (const [key, e] of store.lists) if (e.fetchedAt) writeSnap(`snap:${key}`, { prs: e.prs, fetchedAt: e.fetchedAt, me: store.me, tracked: store.tracked });
    writeSnap("snap:refs", [...store.refs.values()].slice(-300));
  }, 1500);
}

// ---------------------------------------------------------------- details --

const BATCH = 6;
const PARALLEL = 4;
type Want = { ref: string; updatedAt: string; settling: boolean };
const queue = new Map<string, Want>();
const asked = new Map<string, number>(); // lowercase ref → when its details were last asked for
let running = 0;
let onScreen = new Set<string>();

// Still settling: CI running or GitHub still checking mergeability; worth asking first.
const settling = (p: PR) =>
  p.state === "open" && (p.ci.state === "PENDING" || p.ci.state === "EXPECTED" || p.merge.mergeable === "UNKNOWN");

function need(prs: PR[]) {
  for (const p of prs) {
    const k = refOf(p).toLowerCase();
    if (Date.now() - (asked.get(k) ?? 0) < 10_000) continue;
    queue.set(k, { ref: refOf(p), updatedAt: p.updatedAt, settling: !p.partial && settling(p) });
  }
  pump();
}

// The page says what it's showing, in order; those PRs' details are fetched first.
export function showing(refs: string[]) {
  const next = new Set(refs.slice(0, 120).map((r) => r.toLowerCase()));
  if (next.size === onScreen.size && [...next].every((r) => onScreen.has(r))) return;
  onScreen = next;
  pump();
}

function rank(w: Want, k: string) {
  return onScreen.has(k) ? 0 : w.settling ? 1 : 2;
}

function pump() {
  let started = false;
  while (running < PARALLEL && queue.size) {
    const next = [...queue.entries()]
      .sort(([ka, a], [kb, b]) => rank(a, ka) - rank(b, kb) || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, BATCH);
    for (const [k] of next) {
      queue.delete(k);
      asked.set(k, Date.now());
    }
    running++;
    started = true;
    fetchDetails(next.map(([, w]) => w.ref)).finally(() => {
      running--;
      store.refsLoading = running + queue.size;
      changed();
      pump();
    });
  }
  store.refsLoading = running + queue.size;
  if (started) changed();
}

async function fetchDetails(refs: string[]) {
  try {
    const res = await api(`/api/prs/refs?refs=${encodeURIComponent(refs.join(","))}`);
    const byId = new Map((res.prs as PR[]).map((p) => [p.id, { ...p, detail: "fresh" as const }]));
    for (const p of byId.values()) {
      store.refs.set(refOf(p).toLowerCase(), p);
      store.missing.delete(refOf(p).toLowerCase());
    }
    for (const e of store.lists.values()) {
      if (e.prs.some((p) => byId.has(p.id))) e.prs = e.prs.map((p) => byId.get(p.id) ?? p);
    }
    for (const m of res.missing as { ref: string; message: string }[]) store.missing.set(m.ref.toLowerCase(), m.message);
    saveSoon();
  } catch (e) {
    for (const r of refs) store.missing.set(r.toLowerCase(), (e as Error).message);
  }
}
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
  store.needs = readSnap<Need[]>("snap:needs") ?? [];
  const refs = readSnap<PR[]>("snap:refs");
  for (const p of refs ?? []) store.refs.set(refOf(p).toLowerCase(), p);
}

export async function loadGroups() {
  try {
    const r = await api("/api/groups");
    setGroups(r.groups);
    setNeeds(r.needs);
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

function setNeeds(needs: Need[]) {
  store.needs = needs;
  writeSnap("snap:needs", needs);
  changed();
  loadRefs(needs.map((n) => n.on)); // so a PR can say whether what it needs has merged
}
export async function patchNeeds(pr: string, patch: { add?: string[]; remove?: string[] }) {
  setNeeds((await api("/api/needs", { method: "PATCH", body: { pr, ...patch } })).needs);
}
useLinks(() => {
  if (links) return links;
  const known = new Map<string, PR>();
  const all = [...store.refs.values(), ...[...store.lists.values()].flatMap((e) => e.prs)];
  for (const p of all) {
    const k = refOf(p).toLowerCase();
    const had = known.get(k);
    if (!had || p.updatedAt >= had.updatedAt) known.set(k, p);
  }
  return (links = linkPrs(known.values(), store.needs));
});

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
export async function patchGroup(id: string, patch: Partial<Pick<Group, "name" | "description" | "archived" | "sort">> & { add?: string[]; remove?: string[]; order?: string[] }) {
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
    // On the same updatedAt the list's copy is the newer read, unless it lacks the details.
    if (p && (!best || p.updatedAt > best.updatedAt || (p.updatedAt === best.updatedAt && (!p.partial || best.partial)))) best = p;
  }
  return best;
}

// Groups' PRs by reference (merged and closed ones included), through the same queue.
// Skipped unless `fresh`: merged and closed ones (they don't change), ones a list keeps
// current, and anything asked for in the last minute.
const inAList = (p: PR) => [...store.lists.values()].some((e) => e.prs.some((x) => x.id === p.id));
export function loadRefs(refs: string[], fresh = false) {
  const wanted: PR[] = [];
  for (const ref of new Set(refs)) {
    const k = ref.toLowerCase();
    const have = prByRef(ref);
    if (!fresh && Date.now() - (asked.get(k) ?? 0) < 60_000) continue;
    if (!fresh && have && !have.partial && have.state !== "open") continue;
    if (!fresh && have && have.detail === "fresh" && inAList(have)) continue;
    if (fresh) asked.delete(k);
    const [repo, number] = ref.split("#");
    wanted.push(have ?? ({ repo, number: Number(number), updatedAt: "", state: "open", partial: true } as PR));
  }
  need(wanted);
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
// A list already loading is left to finish: starting again would throw its answer away.
export function refreshAll() {
  for (const [key, e] of store.lists) if (!e.loading) loadList(key, true);
  loadGroups().then(() => loadRefs([...store.groups.flatMap((g) => g.prs), ...store.needs.map((x) => x.on)]));
}
