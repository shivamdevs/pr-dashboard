// The dashboard page. Plain DOM, no framework: state lives in a few variables
// below, and each render function redraws one part of the page.

type Check = { name: string; status: "pass" | "fail" | "pending" | "cancelled" | "skip" | "neutral"; url: string | null; at: string | null };
type PR = {
  id: string; repo: string; number: number; title: string; url: string;
  state: "open" | "merged" | "closed"; draft: boolean;
  author: { login: string; avatar: string | null };
  createdAt: string; updatedAt: string; mergedAt: string | null; closedAt: string | null;
  base: string; head: string; headRepo: string | null; additions: number; deletions: number; files: number;
  labels: { name: string; color: string }[];
  review: {
    decision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
    reviews: { login: string; avatar: string | null; state: string; at: string | null }[];
    requested: { name: string; avatar: string | null; team: boolean }[];
  };
  ci: { state: string | null; total: number; superseded: number; counts: Record<Check["status"], number>; checks: Check[] };
  comments: number;
  threads: { total: number; unresolved: number };
  merge: { mergeable: string; status: string; autoMerge: boolean };
  pushedAt: string | null;
};
type Account = { login: string; active: boolean; scopes: string; ok: boolean };
type Tracked = { repo: string; account: string; addedAt: string };
type Owner = { login: string; kind: "user" | "org" | "shared"; avatar: string | null };
type Repo = { name: string; private: boolean; archived: boolean; fork: boolean; pushedAt: string; description: string | null };
type Tone = "good" | "warning" | "serious" | "critical" | "neutral" | "merged";

// ------------------------------------------------------------------ state --

const saved = localStorage;
const ui = {
  who: saved.getItem("who") ?? "mine",
  state: saved.getItem("state") ?? "open",
  sort: saved.getItem("sort") ?? "attention",
  query: "",
  quick: null as string | null,
  repo: null as string | null,
  collapsed: new Set<string>(JSON.parse(saved.getItem("collapsed") ?? "[]")),
  expanded: new Set<string>(),
};
let accounts: Account[] = [];
let tracked: Tracked[] = [];
let data: { prs: PR[]; errors: { account: string; repos: string[]; message: string }[]; fetchedAt: string | null; me: string[] } = {
  prs: [], errors: [], fetchedAt: null, me: [],
};
let loading = false;
let loaded = false;
let request = 0;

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

// ---------------------------------------------------------------- helpers --

const el = (id: string) => document.getElementById(id)!;
const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

async function api<T = any>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch(path, init && {
    method: init.method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(init.body),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body;
}

function ago(iso: string | null): string {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 14) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "");
const n = (v: number) => v.toLocaleString();
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;

const ICON: Record<string, string> = {
  open: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M4 5.3v5.4M12 10.7V6.5a2 2 0 0 0-2-2H7.5M9 3l-1.5 1.5L9 6"/>',
  draft: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M4 5.3v5.4M12 4v.5M12 7.5v1"/>',
  merged: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="8" r="1.8"/><path d="M4 5.3v5.4M4 5.5c0 2 2 2.5 6.2 2.5"/>',
  closed: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M4 5.3v5.4M10.3 3.3l3.4 3.4M13.7 3.3l-3.4 3.4M12 9v1.7"/>',
  check: '<path d="M3 8.5 6.5 12 13 4.5"/>',
  x: '<path d="m4.5 4.5 7 7m0-7-7 7"/>',
  dot: '<circle cx="8" cy="8" r="3" fill="currentColor"/>',
  clock: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.6"/>',
  cancel: '<circle cx="8" cy="8" r="5.8"/><path d="M5 11 11 5"/>',
  minus: '<path d="M4 8h8"/>',
  comment: '<path d="M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z"/>',
  thread: '<path d="M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z"/><path d="M5.5 7.3h5"/>',
  conflict: '<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3M8 11.5v.2"/>',
  stack: '<path d="M2.5 6 8 3l5.5 3L8 9z"/><path d="m2.5 9.5 5.5 3 5.5-3"/>',
  chevron: '<path d="m6 4 4 4-4 4"/>',
  external: '<path d="M9.5 2.5h4v4M13.5 2.5 8 8M6.5 3.5h-4v10h10v-4"/>',
  remove: '<path d="m4.5 4.5 7 7m0-7-7 7"/>',
  bolt: '<path d="M9 1.8 3.5 9h4l-.5 5.2L12.5 7h-4z"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.8c0-.7-.6-1.3-1.3-1.3H3.8c-.7 0-1.3.6-1.3 1.3v5.4c0 .7.6 1.3 1.3 1.3h1.7"/>',
  link: '<path d="M6.8 9.2a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-.6.6M9.2 6.8a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l.6-.6"/>',
  more: '<circle cx="3.5" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12.5" cy="8" r=".9" fill="currentColor"/>',
  user: '<circle cx="8" cy="5.5" r="2.7"/><path d="M2.8 13.8c.6-2.5 2.7-4 5.2-4s4.6 1.5 5.2 4"/>',
  users: '<circle cx="6" cy="5.8" r="2.4"/><path d="M1.8 13.5c.5-2.2 2.2-3.5 4.2-3.5s3.7 1.3 4.2 3.5M10.5 3.6a2.4 2.4 0 0 1 0 4.4M12 10.2c1.2.5 2 1.6 2.3 3.3"/>',
  search: '<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.3 3.3"/>',
  sort: '<path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5"/>',
  repo: '<path d="M4 2.5h8.5v9.5H4.7c-.9 0-1.7.7-1.7 1.6V4.1c0-.9.5-1.6 1-1.6Z"/><path d="M3 13.6c0 .3.3.9 1 .9h2M10 14.5h2.5V12"/>',
  branch: '<circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 6.6c0 2.6-3 2.4-6.2 4.6"/>',
  markdown: '<rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/><path d="M4 10.5v-5l2 2.5 2-2.5v5M11 5.5v5M9.5 9 11 10.5 12.5 9"/>',
  terminal: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="m4.5 6 2 2-2 2M8.5 10.5h3"/>',
  files: '<path d="M9.5 1.5h-5c-.6 0-1 .4-1 1v11c0 .6.4 1 1 1h7c.6 0 1-.4 1-1V4.5z"/><path d="M9.5 1.5v3h3M6 8.5h4M6 11h4"/>',
  commits: '<circle cx="8" cy="8" r="2.3"/><path d="M1.5 8h4.2M10.3 8h4.2"/>',
  details: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M5 6h6M5 8.5h6M5 11h3.5"/>',
  trash: '<path d="M2.5 4.5h11M6 4.5V3c0-.3.2-.5.5-.5h3c.3 0 .5.2.5.5v1.5M4 4.5l.6 8.6c0 .5.5.9 1 .9h4.8c.5 0 1-.4 1-.9l.6-8.6M6.7 7v4.5M9.3 7v4.5"/>',
  github: '<path class="fill" d="M8 .5a7.5 7.5 0 0 0-2.4 14.6c.4.1.5-.2.5-.4v-1.3c-2.1.5-2.5-1-2.5-1-.3-.9-.8-1.1-.8-1.1-.7-.5 0-.5 0-.5.8.1 1.2.8 1.2.8.7 1.2 1.8.8 2.2.6.1-.5.3-.8.5-1-1.7-.2-3.4-.8-3.4-3.7 0-.8.3-1.5.8-2-.1-.2-.3-1 .1-2 0 0 .6-.2 2.1.8a7 7 0 0 1 3.8 0c1.4-1 2.1-.8 2.1-.8.4 1 .2 1.8.1 2 .5.5.8 1.2.8 2 0 2.9-1.8 3.5-3.4 3.7.3.2.5.7.5 1.4v2.1c0 .2.1.5.6.4A7.5 7.5 0 0 0 8 .5Z"/>',
  refresh: '<path d="M13 3.5v3h-3M3 12.5v-3h3"/><path d="M12.6 6.5A5 5 0 0 0 3.8 5M3.4 9.5a5 5 0 0 0 8.8 1.5"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
};
const icon = (name: string, cls = "") =>
  `<svg class="i ${cls}" viewBox="0 0 16 16" aria-hidden="true">${ICON[name] ?? ""}</svg>`;
const badge = (tone: Tone, iconName: string, label: string, title = "") =>
  `<span class="badge tone-${tone}"${title ? ` title="${esc(title)}"` : ""}>${icon(iconName)}<span>${esc(label)}</span></span>`;
const avatar = (src: string | null, login: string, ring = "", title = login) =>
  `<span class="av ${ring}" title="${esc(title)}">${src ? `<img src="${esc(sized(src))}" alt="" loading="lazy">` : `<b>${esc(login.slice(0, 1).toUpperCase())}</b>`}</span>`;
function sized(src: string) {
  try {
    const u = new URL(src);
    if (!u.searchParams.has("size")) u.searchParams.set("s", "48");
    return u.toString();
  } catch {
    return src;
  }
}

// ------------------------------------------------------- what each PR says --

function reviewView(p: PR) {
  const d = p.review.decision;
  if (d === "APPROVED") return { tone: "good" as Tone, icon: "check", label: "Approved" };
  if (d === "CHANGES_REQUESTED") return { tone: "critical" as Tone, icon: "x", label: "Changes requested" };
  if (d === "REVIEW_REQUIRED") return { tone: "warning" as Tone, icon: "dot", label: "Review required" };
  if (p.review.reviews.some((r) => r.state === "APPROVED")) return { tone: "good" as Tone, icon: "check", label: "Approved" };
  return { tone: "neutral" as Tone, icon: "minus", label: "No review needed" };
}

function ciView(p: PR) {
  const s = p.ci.state;
  if (s === "SUCCESS") return { tone: "good" as Tone, icon: "check", label: "Passing" };
  if (s === "FAILURE" || s === "ERROR") return { tone: "critical" as Tone, icon: "x", label: "Failing" };
  if (s === "PENDING" || s === "EXPECTED") return { tone: "warning" as Tone, icon: "clock", label: "Running" };
  return { tone: "neutral" as Tone, icon: "minus", label: "No checks" };
}

function mergeView(p: PR) {
  if (p.state === "merged") return { tone: "merged" as Tone, icon: "merged", label: `Merged ${ago(p.mergedAt)}` };
  if (p.state === "closed") return { tone: "neutral" as Tone, icon: "closed", label: `Closed ${ago(p.closedAt)}` };
  if (p.draft) return { tone: "neutral" as Tone, icon: "draft", label: "Draft" };
  if (p.merge.mergeable === "CONFLICTING" || p.merge.status === "DIRTY")
    return { tone: "critical" as Tone, icon: "conflict", label: "Conflicts" };
  switch (p.merge.status) {
    case "CLEAN":
    case "HAS_HOOKS":
      return { tone: "good" as Tone, icon: "check", label: "Mergeable" };
    case "BEHIND":
      return { tone: "warning" as Tone, icon: "dot", label: "Behind base" };
    case "BLOCKED":
      return { tone: "warning" as Tone, icon: "dot", label: "Blocked" };
    case "UNSTABLE":
      return { tone: "serious" as Tone, icon: "dot", label: "Unstable" };
    case "DRAFT":
      return { tone: "neutral" as Tone, icon: "draft", label: "Draft" };
    default:
      return { tone: "neutral" as Tone, icon: "clock", label: "Checking" };
  }
}

// What has to happen next for an open PR, most pressing first. `rank` orders the
// "Needs attention" sort; tones match the badges.
type Step = { key: string; tone: Tone; icon: string; label: string; rank: number };
function nextStep(p: PR): Step {
  if (p.state === "merged") return { key: "done", tone: "merged", icon: "merged", label: `Merged ${ago(p.mergedAt)}`, rank: 9 };
  if (p.state === "closed") return { key: "done", tone: "neutral", icon: "closed", label: `Closed ${ago(p.closedAt)}`, rank: 9 };
  if (p.merge.mergeable === "CONFLICTING" || p.merge.status === "DIRTY") return { key: "conflicts", tone: "critical", icon: "conflict", label: "Resolve conflicts", rank: 0 };
  const failing = p.ci.counts.fail;
  if (ciView(p).label === "Failing") return { key: "ci", tone: "critical", icon: "x", label: failing ? `Fix ${plural(failing, "failing check")}` : "Fix CI", rank: 0 };
  if (p.review.decision === "CHANGES_REQUESTED") return { key: "changes", tone: "critical", icon: "x", label: "Address requested changes", rank: 1 };
  if (p.threads.unresolved) return { key: "threads", tone: "serious", icon: "thread", label: `Resolve ${plural(p.threads.unresolved, "thread")}`, rank: 2 };
  if (p.draft) return { key: "draft", tone: "neutral", icon: "draft", label: "Draft: mark ready", rank: 6 };
  if (ciView(p).label === "Running") return { key: "running", tone: "warning", icon: "clock", label: "Wait for CI", rank: 4 };
  if (p.review.decision === "REVIEW_REQUIRED")
    return p.review.requested.length || p.review.reviews.length
      ? { key: "review", tone: "warning", icon: "dot", label: "Waiting for review", rank: 5 }
      : { key: "request", tone: "serious", icon: "dot", label: "Request a review", rank: 3 };
  if (p.merge.status === "BEHIND") return { key: "behind", tone: "warning", icon: "dot", label: "Update branch", rank: 3 };
  if (p.merge.status === "BLOCKED") return { key: "blocked", tone: "warning", icon: "dot", label: "Blocked by rules", rank: 5 };
  if (p.merge.status === "UNKNOWN" || !p.merge.status) return { key: "checking", tone: "neutral", icon: "clock", label: "GitHub is checking", rank: 7 };
  return { key: "ready", tone: "good", icon: "check", label: p.merge.autoMerge ? "Auto-merge on" : "Merge it", rank: 2 };
}
// "Needs you": something to do on your side, not waiting on someone else.
const needsYou = (p: PR) => p.state === "open" && ["conflicts", "ci", "changes", "threads", "request", "behind", "ready"].includes(nextStep(p).key);

const QUICK: { key: string; label: string; tone: Tone; icon: string; test: (p: PR) => boolean }[] = [
  { key: "you", label: "Needs you", tone: "serious", icon: "bolt", test: needsYou },
  { key: "review", label: "Awaiting review", tone: "warning", icon: "dot", test: (p) => !p.draft && p.review.decision === "REVIEW_REQUIRED" },
  { key: "approved", label: "Approved", tone: "good", icon: "check", test: (p) => reviewView(p).label === "Approved" },
  { key: "changes", label: "Changes requested", tone: "critical", icon: "x", test: (p) => p.review.decision === "CHANGES_REQUESTED" },
  { key: "failing", label: "CI failing", tone: "critical", icon: "x", test: (p) => ciView(p).label === "Failing" },
  { key: "running", label: "CI running", tone: "warning", icon: "clock", test: (p) => ciView(p).label === "Running" },
  { key: "threads", label: "Unresolved threads", tone: "serious", icon: "thread", test: (p) => p.threads.unresolved > 0 },
  { key: "conflicts", label: "Conflicts", tone: "critical", icon: "conflict", test: (p) => mergeView(p).label === "Conflicts" },
  { key: "ready", label: "Ready to merge", tone: "good", icon: "check", test: (p) => nextStep(p).key === "ready" },
  { key: "drafts", label: "Drafts", tone: "neutral", icon: "draft", test: (p) => p.draft },
];

// PRs after the repo and text filters, before the tile filter.
function scoped(): PR[] {
  const q = ui.query.trim().toLowerCase();
  return data.prs.filter((p) => {
    if (ui.repo && p.repo.toLowerCase() !== ui.repo.toLowerCase()) return false;
    if (!q) return true;
    const hay = [p.title, `#${p.number}`, p.repo, p.head, p.base, p.author.login, ...p.labels.map((l) => l.name)]
      .join(" ")
      .toLowerCase();
    return q.split(/\s+/).every((word) => hay.includes(word));
  });
}

function visible(): PR[] {
  const quick = QUICK.find((t) => t.key === ui.quick);
  const list = scoped().filter((p) => !quick || quick.test(p));
  return list.sort((a, b) =>
    ui.sort === "number"
      ? a.repo.localeCompare(b.repo) || b.number - a.number
      : ui.sort === "attention"
        ? nextStep(a).rank - nextStep(b).rank || b.updatedAt.localeCompare(a.updatedAt)
        : b.updatedAt.localeCompare(a.updatedAt),
  );
}

// head branch → PR, per repository, so a PR based on another's branch shows it's stacked.
function stackIndex(): Map<string, PR> {
  const map = new Map<string, PR>();
  for (const p of data.prs) map.set(`${p.repo}\u0000${p.head}`, p);
  return map;
}

// ---------------------------------------------------------------- render --

function renderAccounts() {
  el("accounts").innerHTML = accounts
    .map(
      (a) => `<span class="acct${a.active ? " active" : ""}${a.ok ? "" : " bad"}" title="${esc(
        `${a.login}${a.active ? " (gh's active account)" : ""}${a.ok ? "" : " — gh can't use this account"}\nscopes: ${a.scopes}`,
      )}">${avatar(`https://github.com/${a.login}.png?size=48`, a.login)}${esc(a.login)}</span>`,
    )
    .join("");
}

function renderFilters() {
  for (const b of el("who").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.who === ui.who);
  for (const b of el("state").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.state === ui.state);
  (el("sort") as HTMLSelectElement).value = ui.sort;
}

// Under the sidebar's breakpoint, the repositories are a select beside the filters.
function renderRepoSelect() {
  const sel = el("repo-select") as HTMLSelectElement;
  const counts = new Map<string, number>();
  for (const p of data.prs) counts.set(p.repo.toLowerCase(), (counts.get(p.repo.toLowerCase()) ?? 0) + 1);
  sel.innerHTML =
    `<option value="">All repositories (${n(data.prs.length)})</option>` +
    tracked.map((t) => `<option value="${esc(t.repo)}">${esc(t.repo)} (${n(counts.get(t.repo.toLowerCase()) ?? 0)})</option>`).join("");
  sel.value = tracked.find((t) => t.repo.toLowerCase() === ui.repo?.toLowerCase())?.repo ?? "";
}

// The tab says how many of your open PRs need something from you.
function renderTitle() {
  const count = ui.state === "open" ? data.prs.filter((p) => data.me.includes(p.author.login) && needsYou(p)).length : 0;
  document.title = count ? `(${count}) Pull requests` : "Pull requests";
}

function renderUpdated() {
  const at = data.fetchedAt;
  el("updated").innerHTML = loading
    ? `<span class="spin"></span>Loading…`
    : at
      ? `Updated <time datetime="${esc(at)}" title="${esc(when(at))}">${ago(at)}</time>`
      : "";
}

function renderTracked() {
  const counts = new Map<string, number>();
  for (const p of data.prs) counts.set(p.repo.toLowerCase(), (counts.get(p.repo.toLowerCase()) ?? 0) + 1);
  if (!tracked.length) {
    el("tracked").innerHTML = `<p class="muted pad">Nothing tracked yet.</p>`;
    return;
  }
  const active = accounts.find((a) => a.active)?.login;
  const byOwner = Map.groupBy(tracked, (t) => t.repo.split("/")[0]);
  el("tracked").innerHTML =
    `<button class="repo-item${ui.repo ? "" : " on"}" data-action="pick-repo" data-repo="">
       ${icon("stack", "dim")}<span class="repo-name">All repositories</span><span class="count">${n(data.prs.length)}</span></button>` +
    [...byOwner]
      .map(
        ([owner, list]) => `<div class="owner-group"><div class="owner">${esc(owner)}</div>${list
          .map((t) => {
            const c = counts.get(t.repo.toLowerCase()) ?? 0;
            const name = t.repo.split("/")[1];
            return `<div class="repo-row">
              <button class="repo-item${ui.repo?.toLowerCase() === t.repo.toLowerCase() ? " on" : ""}" data-action="pick-repo" data-repo="${esc(t.repo)}" title="${esc(`${t.repo}\nread as ${t.account}`)}">
                ${icon("repo", "dim")}<span class="repo-name">${esc(name)}</span>${t.account !== active ? `<span class="via">${esc(t.account)}</span>` : ""}
                <span class="count${c ? "" : " zero"}">${n(c)}</span>
              </button>
              <a class="icon-btn" href="https://github.com/${esc(t.repo)}" target="_blank" rel="noreferrer" title="Open ${esc(t.repo)} on GitHub" aria-label="Open ${esc(t.repo)} on GitHub">${icon("github")}</a>
              <button class="icon-btn danger" data-action="untrack" data-repo="${esc(t.repo)}" title="Stop tracking ${esc(t.repo)}" aria-label="Stop tracking ${esc(t.repo)}">${icon("trash")}</button>
            </div>`;
          })
          .join("")}</div>`,
      )
      .join("");
}

function renderTiles() {
  const base = scoped();
  const tile = (key: string | null, label: string, count: number, tone: Tone | null, iconName: string | null) =>
    `<button class="tile${ui.quick === key ? " on" : ""}${count ? "" : " zero"}" data-action="quick" data-key="${key ?? ""}" aria-pressed="${ui.quick === key}" title="${esc(`${label}: ${n(count)}${key ? (ui.quick === key ? " (click to show all)" : " (click to show only these)") : ""}`)}">
       <span class="tile-label">${tone && iconName ? `<span class="tone-${tone}">${icon(iconName)}</span>` : ""}<span>${esc(label)}</span></span>
       <span class="tile-value">${n(count)}</span></button>`;
  el("tiles").innerHTML =
    tile(null, ui.state === "open" ? "Open" : ui.state === "merged" ? "Merged" : "Closed", base.length, ui.state === "merged" ? "merged" : ui.state === "closed" ? "neutral" : "good", ui.state) +
    QUICK.filter((t) => ui.state === "open" || !["you", "review", "running", "conflicts", "ready", "drafts"].includes(t.key))
      .map((t) => tile(t.key, t.label, base.filter(t.test).length, t.tone, t.icon))
      .join("");
}

function renderErrors() {
  el("errors").innerHTML = data.errors
    .map(
      (e) => `<div class="alert">${icon("conflict")}<div><b>${e.account ? `Couldn't read ${esc(e.repos.join(", "))} as ${esc(e.account)}` : "Couldn't load pull requests"}</b><br>${esc(e.message)}</div></div>`,
    )
    .join("");
}

function prRow(p: PR, stacks: Map<string, PR>): string {
  const rv = reviewView(p);
  const cv = ciView(p);
  const mv = mergeView(p);
  const step = nextStep(p);
  const open = ui.expanded.has(p.id);
  const parent = stacks.get(`${p.repo}\u0000${p.base}`);
  const mine = data.me.includes(p.author.login);
  const stateIcon = p.state === "merged" ? "merged" : p.state === "closed" ? "closed" : p.draft ? "draft" : "open";
  const stateTone = p.state === "merged" ? "merged" : p.state === "closed" ? "critical" : p.draft ? "neutral" : "good";

  const profile = (login: string, inner: string, team = false) =>
    team ? inner : `<a href="https://github.com/${esc(login)}" target="_blank" rel="noreferrer">${inner}</a>`;
  const people = [
    ...p.review.reviews.map((r) =>
      profile(r.login, avatar(r.avatar, r.login, `ring-${r.state === "APPROVED" ? "good" : r.state === "CHANGES_REQUESTED" ? "critical" : "neutral"}`,
        `${r.login}: ${r.state.toLowerCase().replace(/_/g, " ")} ${ago(r.at)}`))),
    ...p.review.requested.map((r) => profile(r.name, avatar(r.avatar, r.name, "ring-pending", `${r.name}: review requested`), r.team)),
  ];
  const c = p.ci.counts;
  const count = (v: number, tone: Tone, ic: string, what: string) =>
    v ? `<span class="tone-${tone}" title="${esc(`${n(v)} ${what}`)}">${icon(ic)}${n(v)}</span>` : "";
  const ciCounts = [
    count(c.fail, "critical", "x", "failed"),
    count(c.pending, "warning", "clock", "running or queued"),
    count(c.cancelled, "neutral", "cancel", "cancelled"),
    count(c.pass, "good", "check", "passed"),
    count(c.skip + c.neutral, "neutral", "minus", "skipped or neutral"),
  ].join("");
  const threads = p.threads.total
    ? p.threads.unresolved
      ? `<span class="tone-serious">${icon("thread")}</span>${n(p.threads.unresolved)} of ${n(p.threads.total)} unresolved`
      : `<span class="tone-good">${icon("thread")}</span>${plural(p.threads.total, "thread")} resolved`
    : `<span class="muted">${icon("thread")}No threads</span>`;

  return `<article class="pr${open ? " open" : ""}" data-id="${esc(p.id)}">
    <div class="pr-title-cell">
      <span class="state tone-${stateTone}" title="${esc(p.draft ? "Draft" : p.state)}">${icon(stateIcon)}</span>
      <div class="pr-text">
        <div class="pr-line">
          <a class="pr-title" href="${esc(p.url)}" target="_blank" rel="noreferrer">${esc(p.title)}</a>
          <a class="num" href="${esc(p.url)}" target="_blank" rel="noreferrer">#${p.number}</a>
          ${p.draft ? `<span class="chip">Draft</span>` : ""}
          <button class="icon-btn reveal" data-action="copy" data-what="link" title="Copy link" aria-label="Copy link to #${p.number}">${icon("link")}</button>
          ${p.labels.map((l) => `<a class="label" href="${esc(`https://github.com/${p.repo}/pulls?q=${encodeURIComponent(`is:pr label:"${l.name}"`)}`)}" target="_blank" rel="noreferrer"><i style="background:#${esc(l.color)}"></i>${esc(l.name)}</a>`).join("")}
        </div>
        <div class="pr-meta">
          ${!mine || ui.who === "all" ? `<a class="who" href="https://github.com/${esc(p.author.login)}" target="_blank" rel="noreferrer">${avatar(p.author.avatar, p.author.login)}${esc(p.author.login)}</a>` : ""}
          <span class="branch">${icon("branch")}${branchLink(p.repo, p.base)} ← ${branchLink(p.headRepo ?? p.repo, p.head, p.headRepo && p.headRepo !== p.repo ? p.headRepo.split("/")[0] : "")}
            <button class="icon-btn reveal" data-action="copy" data-what="branch" title="Copy branch name" aria-label="Copy branch name ${esc(p.head)}">${icon("copy")}</button></span>
          ${parent ? `<a class="chip stack" href="${esc(parent.url)}" target="_blank" rel="noreferrer" title="${esc(`Based on #${parent.number}'s branch: ${parent.title}`)}">${icon("stack")}on #${parent.number}</a>` : ""}
          <span title="${esc(`Updated ${when(p.updatedAt)}${p.pushedAt ? `\nLatest commit ${when(p.pushedAt)}` : ""}`)}">updated ${ago(p.updatedAt)}</span>
          <span class="size" title="${plural(p.files, "file")} changed"><span class="add">+${n(p.additions)}</span> <span class="del">−${n(p.deletions)}</span></span>
        </div>
      </div>
    </div>
    <div class="cell" data-label="Review">
      ${badge(rv.tone, rv.icon, rv.label)}
      <div class="people">${people.slice(0, 6).join("")}${people.length > 6 ? `<span class="more">+${people.length - 6}</span>` : ""}</div>
    </div>
    <button class="cell ci-cell" data-label="CI" data-action="toggle" aria-expanded="${open}" title="Show checks">
      ${badge(cv.tone, cv.icon, cv.label)}
      <div class="counts">${ciCounts}</div>
    </button>
    <div class="cell talk" data-label="Conversation">
      <div title="Comments, including review comments">${icon("comment")}${plural(p.comments, "comment")}</div>
      <div>${threads}</div>
    </div>
    <div class="cell next" data-label="Next step">
      ${badge(step.tone, step.icon, step.label)}
      ${p.state === "open" ? `<div class="muted small sub">${icon(mv.icon, `tone-${mv.tone}`)}${esc(mv.label)}${p.merge.autoMerge ? " · auto-merge" : ""}</div>` : ""}
    </div>
    <div class="row-actions">
      <button class="icon-btn" data-action="menu" title="Copy and open" aria-label="Actions for #${p.number}" aria-haspopup="menu">${icon("more")}</button>
      <button class="expand" data-action="toggle" title="${open ? "Hide" : "Show"} details" aria-label="Details" aria-expanded="${open}">${icon("chevron")}</button>
    </div>
    ${open ? detail(p) : ""}
  </article>`;
}

function branchLink(repo: string, branch: string, owner = "") {
  return `<a class="ref" href="${esc(`https://github.com/${repo}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`)}" target="_blank" rel="noreferrer" title="${esc(`${repo}: ${branch}`)}"><code>${owner ? `${esc(owner)}:` : ""}${esc(branch)}</code></a>`;
}

// What the row's menu and the detail panel offer, in one place.
const ACTIONS: { key: string; icon: string; label: string; short?: string; group: "open" | "copy" }[] = [
  { key: "open", icon: "github", label: "Open on GitHub", group: "open" },
  { key: "files", icon: "files", label: "Files changed", group: "open" },
  { key: "checks", icon: "check", label: "Checks", group: "open" },
  { key: "commits", icon: "commits", label: "Commits", group: "open" },
  { key: "link", icon: "link", label: "Copy link", short: "Link", group: "copy" },
  { key: "markdown", icon: "markdown", label: "Copy as Markdown", short: "Markdown", group: "copy" },
  { key: "ref", icon: "copy", label: "Copy owner/repo#number", short: "owner/repo#number", group: "copy" },
  { key: "branch", icon: "branch", label: "Copy branch name", short: "Branch name", group: "copy" },
  { key: "checkout", icon: "terminal", label: "Copy gh pr checkout", short: "Checkout command", group: "copy" },
];
const openUrl = (p: PR, key: string) => (key === "open" ? p.url : `${p.url}/${key}`);
function copyText(p: PR, what: string): [string, string] {
  switch (what) {
    case "markdown": return [`[${p.title.replace(/[[\]]/g, "\\$&")} (${p.repo}#${p.number})](${p.url})`, "Markdown link"];
    case "ref": return [`${p.repo}#${p.number}`, `${p.repo}#${p.number}`];
    case "branch": return [p.head, `branch ${p.head}`];
    case "checkout": return [`gh pr checkout ${p.number} --repo ${p.repo}`, "checkout command"];
    default: return [p.url, "link"];
  }
}
async function copy(p: PR, what: string) {
  const [text, label] = copyText(p, what);
  if (await writeClipboard(text)) toast(`Copied ${label}`);
  else manualCopy(text, label);
}

// Where the page may not write the clipboard (an app's embedded browser), it shows the
// text selected so ⌘C / Ctrl+C copies it.
function manualCopy(text: string, label: string) {
  toast("");
  const t = document.querySelector<HTMLDivElement>(".toast")!;
  const key = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘C" : "Ctrl+C";
  t.classList.add("copy-box");
  t.innerHTML = `<span>Press <kbd>${key}</kbd> to copy the ${esc(label)}</span><input readonly aria-label="${esc(label)}" value="${esc(text)}"><button class="btn small" aria-label="Close">${icon("x")}</button>`;
  const input = t.querySelector("input")!;
  input.focus();
  input.select();
  input.addEventListener("copy", () => setTimeout(() => toast(`Copied ${label}`), 0));
  input.addEventListener("keydown", (e) => e.key === "Escape" && t.remove());
  t.querySelector("button")!.addEventListener("click", () => t.remove());
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.remove(), 20_000);
}

// The async clipboard needs permission some embedded browsers don't give; the old
// copy command works from a click there.
async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {}
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:-100px;opacity:0";
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  area.remove();
  return ok;
}

function detail(p: PR): string {
  const checks = p.ci.checks;
  const icons: Record<Check["status"], [Tone, string]> = {
    fail: ["critical", "x"], pending: ["warning", "clock"], cancelled: ["neutral", "cancel"], pass: ["good", "check"],
    skip: ["neutral", "minus"], neutral: ["neutral", "minus"],
  };
  return `<div class="detail">
    <section>
      <h3>Checks <span class="muted">${n(p.ci.total)}</span></h3>
      ${checks.length ? `<ul class="checks">${checks
        .map((c) => {
          const [tone, ic] = icons[c.status];
          const name = c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noreferrer">${esc(c.name)}</a>` : esc(c.name);
          return `<li><span class="tone-${tone}">${icon(ic)}</span>${name}</li>`;
        })
        .join("")}</ul>${p.ci.total > checks.length ? `<p class="muted small">Showing the first ${n(checks.length)}.</p>` : ""}${p.ci.superseded ? `<p class="muted small">${plural(p.ci.superseded, "older run")} of these checks on the same commit not shown.</p>` : ""}` : `<p class="muted">No checks on the latest commit.</p>`}
    </section>
    <section>
      <h3>Reviews</h3>
      ${p.review.reviews.length || p.review.requested.length ? `<ul class="reviews">${[
        ...p.review.reviews.map((r) => `<li>${avatar(r.avatar, r.login)}<b>${esc(r.login)}</b> <span class="tone-${r.state === "APPROVED" ? "good" : r.state === "CHANGES_REQUESTED" ? "critical" : "neutral"}">${esc(r.state.toLowerCase().replace(/_/g, " "))}</span> <span class="muted">${ago(r.at)}</span></li>`),
        ...p.review.requested.map((r) => `<li>${avatar(r.avatar, r.name)}<b>${esc(r.name)}</b>${r.team ? ` <span class="muted">team</span>` : ""} <span class="muted">requested</span></li>`),
      ].join("")}</ul>` : `<p class="muted">No reviews or requests yet.</p>`}
      <h3>Open</h3>
      <p class="links">${ACTIONS.filter((a) => a.group === "open")
        .map((a) => `<a class="btn small" href="${esc(openUrl(p, a.key))}" target="_blank" rel="noreferrer">${icon(a.icon)}${a.key === "files" ? `Files (${n(p.files)})` : a.key === "open" ? "Conversation" : a.label}</a>`)
        .join("")}</p>
      <h3>Copy</h3>
      <p class="links">${ACTIONS.filter((a) => a.group === "copy")
        .map((a) => `<button class="btn small" data-action="copy" data-what="${a.key}">${icon(a.icon)}${esc(a.short ?? a.label)}</button>`)
        .join("")}</p>
      <p class="muted small">Opened ${ago(p.createdAt)} by ${esc(p.author.login)}${p.pushedAt ? ` · latest commit ${ago(p.pushedAt)}` : ""} · ${esc(p.head)} → ${esc(p.base)}</p>
    </section>
  </div>`;
}

function renderList() {
  const list = el("list");
  if (!loaded && loading) {
    list.innerHTML = `<div class="empty"><span class="spin"></span>Loading pull requests…</div>`;
    return;
  }
  if (!tracked.length) {
    list.innerHTML = `<div class="empty"><h2>No repositories yet</h2><p>Pick the repositories to watch, from either account.</p>
      <button class="btn primary" data-action="open-picker">Add repositories</button></div>`;
    return;
  }
  const prs = visible();
  if (!prs.length) {
    const what = ui.state === "open" ? "open" : ui.state;
    list.innerHTML = `<div class="empty"><h2>Nothing here</h2><p>No ${what} pull requests${ui.who === "mine" ? " by you" : ""} match.</p></div>`;
    return;
  }
  const stacks = stackIndex();
  const groups = Map.groupBy(prs, (p) => p.repo);
  const order = [...groups.keys()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  list.innerHTML = order
    .map((repo) => {
      const items = groups.get(repo)!;
      const shut = ui.collapsed.has(repo);
      return `<section class="group${shut ? " shut" : ""}">
        <header class="group-head">
          <button class="group-toggle" data-action="collapse" data-repo="${esc(repo)}" aria-expanded="${!shut}" title="${shut ? "Expand" : "Collapse"}">${icon("chevron")}</button>
          <a class="group-name" href="https://github.com/${esc(repo)}" target="_blank" rel="noreferrer">${icon("repo")}<span>${esc(repo)}</span></a>
          <span class="count">${n(items.length)}</span>
          <a class="muted small push" href="https://github.com/${esc(repo)}/pulls" target="_blank" rel="noreferrer" title="Pull requests on GitHub">${icon("github")}Pull requests${icon("external")}</a>
        </header>
        ${shut ? "" : `<div class="cols"><span>Pull request</span><span>Review</span><span>CI</span><span>Conversation</span><span>Next step</span><span></span></div>
        ${items.map((p) => prRow(p, stacks)).join("")}`}
      </section>`;
    })
    .join("");
}

function renderAll() {
  renderFilters();
  renderRepoSelect();
  renderTitle();
  renderUpdated();
  renderTracked();
  renderTiles();
  renderErrors();
  renderList();
}

// ------------------------------------------------------------------ data --

// The last answer for each view, kept in the browser so the page paints at once.
const snapKey = () => `snap:${ui.state}:${ui.who}`;
function restoreSnapshot(): boolean {
  try {
    const s = JSON.parse(saved.getItem(snapKey()) ?? "null");
    if (!s?.prs) return false;
    data = { prs: s.prs, errors: [], fetchedAt: s.fetchedAt, me: s.me ?? [] };
    if (s.tracked) tracked = s.tracked;
    loaded = true;
    return true;
  } catch {
    return false;
  }
}
function saveSnapshot() {
  try {
    saved.setItem(snapKey(), JSON.stringify({ prs: data.prs, fetchedAt: data.fetchedAt, me: data.me, tracked }));
  } catch {} // Over the storage quota: the page still works, it just paints later.
}

async function loadPrs(fresh = false) {
  const mine = ++request;
  loading = true;
  renderUpdated();
  if (!loaded) renderList();
  let stale = false;
  try {
    const r = await api(`/api/prs?state=${ui.state}&who=${ui.who}${fresh ? "&fresh=1" : ""}`);
    if (mine !== request) return;
    data = { prs: r.prs, errors: r.errors, fetchedAt: r.fetchedAt, me: r.me };
    tracked = r.tracked;
    saveSnapshot();
    // The server answers from its cache first; an old answer means ask for a new one.
    stale = !fresh && Date.now() - new Date(r.fetchedAt).getTime() > 60_000;
  } catch (e) {
    if (mine !== request) return;
    data = { ...data, errors: [{ account: "", repos: [], message: (e as Error).message }] };
  }
  loading = false;
  loaded = true;
  renderAll();
  if (stale) loadPrs(true);
}

// Switching view: show what's known for it now, then load.
function switchView() {
  ui.quick = null;
  loaded = false;
  data = { prs: [], errors: [], fetchedAt: null, me: data.me };
  restoreSnapshot();
  renderAll();
  loadPrs();
}

// A dialog for anything that removes something: says what goes, waits for a click.
function confirmAction(o: { title: string; body: string; action: string }): Promise<boolean> {
  const d = el("confirm") as HTMLDialogElement;
  el("confirm-title").textContent = o.title;
  el("confirm-body").textContent = o.body;
  el("confirm-ok").innerHTML = `${icon("trash")}${esc(o.action)}`;
  d.returnValue = "";
  d.showModal();
  (el("confirm-cancel") as HTMLButtonElement).focus();
  return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "ok"), { once: true }));
}

async function untrack(repo: string) {
  const prs = data.prs.filter((p) => p.repo === repo).length;
  const ok = await confirmAction({
    title: `Stop tracking ${repo}?`,
    body: `${prs ? `Its ${plural(prs, "pull request")} will leave the dashboard. ` : ""}Nothing changes on GitHub, and you can add it back with Add.`,
    action: "Stop tracking",
  });
  if (!ok) return;
  const before = tracked.find((t) => t.repo === repo);
  tracked = (await api("/api/tracked", { method: "DELETE", body: { repo } })).tracked;
  if (ui.repo === repo) ui.repo = null;
  data = { ...data, prs: data.prs.filter((p) => p.repo !== repo) };
  renderAll();
  if (before) toast(`Stopped tracking ${repo}`, "Undo", async () => {
    tracked = (await api("/api/tracked", { method: "POST", body: { repos: [before] } })).tracked;
    loadPrs(true);
  });
}

// The row's "⋯" menu: one floating element, placed under its button.
const menu = document.createElement("div");
menu.className = "menu";
menu.setAttribute("role", "menu");
menu.hidden = true;
document.body.append(menu);
let menuFor: string | null = null;

function openMenu(button: HTMLElement, p: PR) {
  const item = (a: (typeof ACTIONS)[number]) =>
    a.group === "open"
      ? `<a role="menuitem" href="${esc(openUrl(p, a.key))}" target="_blank" rel="noreferrer">${icon(a.icon)}${esc(a.label)}${icon("external", "dim end")}</a>`
      : `<button role="menuitem" data-action="copy" data-what="${a.key}" data-id="${esc(p.id)}">${icon(a.icon)}${esc(a.label)}</button>`;
  menu.innerHTML =
    ACTIONS.filter((a) => a.group === "open").map(item).join("") +
    `<hr>` +
    ACTIONS.filter((a) => a.group === "copy").map(item).join("") +
    `<hr><button role="menuitem" data-action="toggle" data-id="${esc(p.id)}">${icon("details")}${ui.expanded.has(p.id) ? "Hide" : "Show"} details</button>`;
  menu.hidden = false;
  menuFor = p.id;
  const r = button.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  menu.style.top = `${r.bottom + 4 + h > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4}px`;
  menu.querySelector<HTMLElement>("[role=menuitem]")?.focus();
}
function closeMenu() {
  menu.hidden = true;
  menuFor = null;
}
const prById = (id: string | undefined) => data.prs.find((p) => p.id === id);

let toastTimer = 0;
function toast(message: string, action?: string, run?: () => void) {
  let t = document.querySelector<HTMLDivElement>(".toast");
  if (!t) {
    t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    document.body.append(t);
  }
  t.classList.remove("copy-box");
  t.innerHTML = `<span>${esc(message)}</span>${action ? `<button class="btn small">${esc(action)}</button>` : ""}`;
  t.querySelector("button")?.addEventListener("click", () => {
    t!.remove();
    run?.();
  });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t?.remove(), 6000);
}

// ---------------------------------------------------------------- picker --

const dialog = el("picker") as HTMLDialogElement;

async function openPicker() {
  picker.selected.clear();
  picker.status = "";
  picker.filter = "";
  (el("picker-filter") as HTMLInputElement).value = "";
  const sel = el("picker-account") as HTMLSelectElement;
  sel.innerHTML = accounts.map((a) => `<option value="${esc(a.login)}">${esc(a.login)}${a.active ? " (active)" : ""}</option>`).join("");
  picker.account ||= accounts.find((a) => a.active)?.login ?? accounts[0]?.login ?? "";
  sel.value = picker.account;
  dialog.showModal();
  await loadOwners();
}

async function loadOwners() {
  picker.owners = [];
  picker.repos = [];
  picker.error = "";
  picker.loading = true;
  renderPicker();
  try {
    picker.owners = (await api(`/api/owners?account=${encodeURIComponent(picker.account)}`)).owners;
    const keep = picker.owner && picker.owners.find((o) => o.kind === picker.owner!.kind && o.login === picker.owner!.login);
    await loadRepos(keep || picker.owners[0]);
  } catch (e) {
    picker.error = (e as Error).message;
    picker.loading = false;
    renderPicker();
  }
}

async function loadRepos(owner: Owner) {
  picker.owner = owner;
  picker.repos = [];
  picker.error = "";
  picker.loading = true;
  renderPicker();
  try {
    const q = new URLSearchParams({ account: picker.account, kind: owner.kind, owner: owner.login });
    picker.repos = (await api(`/api/repos?${q}`)).repos;
  } catch (e) {
    picker.error = (e as Error).message;
  }
  picker.loading = false;
  renderPicker();
}

function renderPicker() {
  el("picker-owners").innerHTML = picker.owners
    .map((o) => {
      const on = picker.owner?.kind === o.kind && picker.owner?.login === o.login;
      const label = o.kind === "shared" ? "Shared with you" : o.login;
      return `<button type="button" class="owner-item${on ? " on" : ""}" data-action="pick-owner" data-kind="${o.kind}" data-login="${esc(o.login)}">
        ${o.kind === "shared" ? `<span class="av"><b>⋯</b></span>` : avatar(o.avatar, o.login)}<span>${esc(label)}</span>
        <span class="muted small">${o.kind === "user" ? "you" : o.kind === "org" ? "org" : ""}</span></button>`;
    })
    .join("");

  const known = new Set(tracked.map((t) => t.repo.toLowerCase()));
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
  const add = el("picker-add") as HTMLButtonElement;
  add.disabled = count === 0;
  add.textContent = count ? `Add ${plural(count, "repository", "repositories")}` : "Add";
  el("picker-status").textContent = picker.status || (picker.repos.length ? `${n(picker.repos.length)} repositories` : "");
}

async function addSelected() {
  const repos = [...picker.selected].map((repo) => ({ repo, account: picker.account }));
  if (!repos.length) return;
  tracked = (await api("/api/tracked", { method: "POST", body: { repos } })).tracked;
  dialog.close();
  toast(`Tracking ${plural(repos.length, "more repository", "more repositories")}`);
  loadPrs(true);
}

async function addByName() {
  const input = el("picker-name") as HTMLInputElement;
  const name = input.value.trim();
  if (!name) return;
  picker.status = "Checking…";
  renderPicker();
  try {
    const { repo } = await api(`/api/repo?account=${encodeURIComponent(picker.account)}&name=${encodeURIComponent(name)}`);
    tracked = (await api("/api/tracked", { method: "POST", body: { repos: [{ repo: repo.name, account: picker.account }] } })).tracked;
    picker.status = `Tracking ${repo.name}`;
    input.value = "";
    loadPrs(true);
  } catch (e) {
    picker.status = (e as Error).message;
  }
  renderPicker();
}

// ---------------------------------------------------------------- events --

document.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement;
  if (!menu.hidden && !target.closest(".menu") && !target.closest("[data-action=menu]")) closeMenu();
  if (target.closest(".menu a")) closeMenu();
  const t = target.closest<HTMLElement>("[data-action],[data-who],[data-state]");
  if (!t) return;
  if (t.dataset.who) {
    ui.who = t.dataset.who;
    saved.setItem("who", ui.who);
    switchView();
    return;
  }
  if (t.dataset.state) {
    ui.state = t.dataset.state;
    saved.setItem("state", ui.state);
    switchView();
    return;
  }
  switch (t.dataset.action) {
    case "refresh":
      loadPrs(true);
      break;
    case "open-picker":
      openPicker();
      break;
    case "quick":
      ui.quick = t.dataset.key && ui.quick !== t.dataset.key ? t.dataset.key : null;
      renderTiles();
      renderList();
      break;
    case "pick-repo":
      ui.repo = t.dataset.repo || null;
      ui.quick = null;
      renderAll();
      break;
    case "untrack":
      untrack(t.dataset.repo!).catch((e) => toast(e.message));
      break;
    case "collapse": {
      const repo = t.dataset.repo!;
      ui.collapsed.has(repo) ? ui.collapsed.delete(repo) : ui.collapsed.add(repo);
      saved.setItem("collapsed", JSON.stringify([...ui.collapsed]));
      renderList();
      break;
    }
    case "toggle": {
      const id = t.dataset.id ?? t.closest<HTMLElement>(".pr")!.dataset.id!;
      ui.expanded.has(id) ? ui.expanded.delete(id) : ui.expanded.add(id);
      closeMenu();
      renderList();
      break;
    }
    case "menu": {
      const id = t.closest<HTMLElement>(".pr")!.dataset.id!;
      const p = prById(id);
      if (menuFor === id) closeMenu();
      else if (p) openMenu(t, p);
      break;
    }
    case "copy": {
      const p = prById(t.dataset.id ?? t.closest<HTMLElement>(".pr")?.dataset.id);
      if (p) copy(p, t.dataset.what ?? "link");
      closeMenu();
      break;
    }
    case "pick-owner": {
      const o = picker.owners.find((x) => x.kind === t.dataset.kind && x.login === t.dataset.login);
      if (o) loadRepos(o);
      break;
    }
    case "add-selected":
      addSelected().catch((e) => { picker.status = e.message; renderPicker(); });
      break;
    case "add-by-name":
      addByName();
      break;
  }
});

el("picker-repos").addEventListener("change", (ev) => {
  const box = ev.target as HTMLInputElement;
  const repo = box.dataset.repo;
  if (!repo) return;
  box.checked ? picker.selected.add(repo) : picker.selected.delete(repo);
  renderPicker();
});
el("picker-account").addEventListener("change", (ev) => {
  picker.account = (ev.target as HTMLSelectElement).value;
  picker.selected.clear();
  loadOwners();
});
el("picker-filter").addEventListener("input", (ev) => {
  picker.filter = (ev.target as HTMLInputElement).value;
  renderPicker();
});
el("picker-name").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    addByName();
  }
});
el("search").addEventListener("input", (ev) => {
  ui.query = (ev.target as HTMLInputElement).value;
  renderTiles();
  renderList();
});
el("repo-select").addEventListener("change", (ev) => {
  ui.repo = (ev.target as HTMLSelectElement).value || null;
  ui.quick = null;
  renderAll();
});
el("sort").addEventListener("change", (ev) => {
  ui.sort = (ev.target as HTMLSelectElement).value;
  saved.setItem("sort", ui.sort);
  renderList();
});
document.addEventListener("keydown", (ev) => {
  if (!menu.hidden) {
    const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (ev.key === "Escape") { closeMenu(); ev.preventDefault(); return; }
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      items[(at + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      return;
    }
  }
  const typing = (ev.target as HTMLElement).closest("input, select, textarea") || dialog.open || (el("confirm") as HTMLDialogElement).open;
  if (typing || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (ev.key === "/") {
    ev.preventDefault();
    (el("search") as HTMLInputElement).focus();
  } else if (ev.key === "r") {
    loadPrs(true);
  }
});

// Keep it current: every two minutes while visible, and on coming back to the tab.
setInterval(() => {
  if (document.visibilityState === "visible") loadPrs(true);
}, 120_000);
setInterval(renderUpdated, 30_000);
addEventListener("scroll", closeMenu, { passive: true });
addEventListener("resize", closeMenu);
document.addEventListener("visibilitychange", () => {
  const age = data.fetchedAt ? Date.now() - new Date(data.fetchedAt).getTime() : Infinity;
  if (document.visibilityState === "visible" && age > 60_000) loadPrs(true);
});

// ----------------------------------------------------------------- start --

// Icons in the static markup: <i data-icon="name"></i>.
for (const slot of document.querySelectorAll<HTMLElement>("[data-icon]")) slot.outerHTML = icon(slot.dataset.icon!);

restoreSnapshot();
renderAll();
api("/api/accounts")
  .then((r) => {
    accounts = r.accounts;
    renderAccounts();
  })
  .catch((e) => toast(`gh accounts: ${e.message}`));
loadPrs();
