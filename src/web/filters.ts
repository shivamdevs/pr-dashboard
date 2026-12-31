// The pull request list's filters. They live in the URL (so a reload or a link keeps
// them) and the last ones used are saved in the browser, so /prs opens as you left it.
import { days } from "./lib";
import { ciView, isBot, needsYou, nextStep, reviewView, STEPS, type PR, type View } from "./model";

export type Filters = {
  who: "mine" | "all";
  state: "open" | "merged" | "closed";
  q: string;
  quick: string;
  sort: "attention" | "updated" | "created" | "number" | "size";
  by: "repo" | "group" | "step" | "none";
  hide: string[];
  repo: string[];
  ci: string;
  review: string;
  step: string[];
  author: string[];
  label: string[];
  age: string;
};

export const DEFAULTS: Filters = {
  who: "mine", state: "open", q: "", quick: "", sort: "attention", by: "repo",
  hide: [], repo: [], ci: "", review: "", step: [], author: [], label: [], age: "",
};
const LISTS = ["hide", "repo", "step", "author", "label"] as const;
const KEY = "prs:filters";

export function fromQuery(q: URLSearchParams): Filters {
  const f: any = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS) as (keyof Filters)[]) {
    const v = q.get(k);
    if (v === null) continue;
    f[k] = (LISTS as readonly string[]).includes(k) ? v.split(",").filter(Boolean) : v;
  }
  if (!["mine", "all"].includes(f.who)) f.who = "mine";
  if (!["open", "merged", "closed"].includes(f.state)) f.state = "open";
  return f;
}

export function toQuery(f: Filters): string {
  const q = new URLSearchParams();
  for (const k of Object.keys(DEFAULTS) as (keyof Filters)[]) {
    const v = f[k];
    const value = Array.isArray(v) ? v.join(",") : v;
    const def = DEFAULTS[k];
    if (value !== (Array.isArray(def) ? def.join(",") : def)) q.set(k, value);
  }
  return q.toString().replace(/%2C/g, ",");
}

export const savedQuery = () => localStorage.getItem(KEY) ?? "";
export const saveFilters = (f: Filters) => localStorage.setItem(KEY, toQuery({ ...f, q: "", quick: "" }));
export const savedFilters = () => fromQuery(new URLSearchParams(savedQuery()));

// What's hidden everywhere (drafts, bots): the overview follows the list's choice.
export const hiddenBy = (f: Pick<Filters, "hide">) => (p: PR) =>
  !(f.hide.includes("drafts") && p.draft) && !(f.hide.includes("bots") && isBot(p));

export const CI: Record<string, string> = { failing: "Failing", running: "Running", passing: "Passing", none: "No checks" };
export const REVIEW: Record<string, string> = { approved: "Approved", changes: "Changes requested", required: "Review required", none: "No review needed" };
export const AGE: Record<string, string> = {
  "1d": "Updated today", "7d": "Updated this week", "30d": "Updated this month",
  old7: "Not updated for a week", old30: "Not updated for a month",
};
const ciKey = (v: View) => ({ Failing: "failing", Running: "running", Passing: "passing" })[v.label] ?? "none";
const reviewKey = (v: View) => ({ Approved: "approved", "Changes requested": "changes", "Review required": "required" })[v.label] ?? "none";

function ageOk(p: PR, a: string) {
  const d = days(p.updatedAt);
  switch (a) {
    case "1d": return d <= 1;
    case "7d": return d <= 7;
    case "30d": return d <= 30;
    case "old7": return d > 7;
    case "old30": return d > 30;
    default: return true;
  }
}

// Everything except the tile (quick) filter, which the tiles count across.
export function applyFilters(prs: PR[], f: Filters): PR[] {
  const words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const lower = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()));
  const repos = lower(f.repo);
  const authors = lower(f.author);
  const labels = lower(f.label);
  const shown = hiddenBy(f);
  return prs.filter((p) => {
    if (!shown(p)) return false;
    if (repos.size && !repos.has(p.repo.toLowerCase())) return false;
    if (authors.size && !authors.has(p.author.login.toLowerCase())) return false;
    if (labels.size && !p.labels.some((l) => labels.has(l.name.toLowerCase()))) return false;
    // Details still loading: kept for now (shown as loading, and fetched first), then judged.
    const later = !!p.partial && p.state === "open";
    if (f.ci && !later && ciKey(ciView(p)) !== f.ci) return false;
    if (f.review && !later && reviewKey(reviewView(p)) !== f.review) return false;
    if (f.step.length && !later && !f.step.includes(nextStep(p).key)) return false;
    if (f.age && !ageOk(p, f.age)) return false;
    if (!words.length) return true;
    const hay = [p.title, `#${p.number}`, p.repo, p.head, p.base, p.author.login, ...p.labels.map((l) => l.name)].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// The tiles: counts that double as one-click filters.
export const QUICK: { key: string; label: string; tone: View["tone"]; icon: string; help: string; open: boolean; test: (p: PR, me: string[]) => boolean }[] = [
  { key: "you", label: "Needs you", tone: "serious", icon: "bolt", open: true, help: "Something to do on the author's side: fix CI or conflicts, answer reviews, update the branch, request a review, or merge.", test: needsYou },
  { key: "requested", label: "Asks for your review", tone: "warning", icon: "eye", open: true, help: "Open PRs where one of your accounts is asked to review. Team requests aren't counted.", test: (p, me) => p.review.requested.some((r) => !r.team && me.some((m) => m.toLowerCase() === r.name.toLowerCase())) },
  { key: "review", label: "Awaiting review", tone: "warning", icon: "dot", open: true, help: "Ready PRs that still need an approving review.", test: (p) => !p.draft && p.review.decision === "REVIEW_REQUIRED" },
  { key: "approved", label: "Approved", tone: "good", icon: "check", open: false, help: "Approved by the reviewers GitHub requires.", test: (p) => reviewView(p).label === "Approved" },
  { key: "changes", label: "Changes requested", tone: "critical", icon: "x", open: false, help: "A reviewer asked for changes.", test: (p) => p.review.decision === "CHANGES_REQUESTED" },
  { key: "failing", label: "CI failing", tone: "critical", icon: "x", open: false, help: "A check failed on the latest commit. Older, re-run runs don't count.", test: (p) => ciView(p).label === "Failing" },
  { key: "running", label: "CI running", tone: "warning", icon: "clock", open: true, help: "Checks still running or queued.", test: (p) => ciView(p).label === "Running" },
  { key: "threads", label: "Unresolved threads", tone: "serious", icon: "thread", open: false, help: "Review threads nobody has resolved yet.", test: (p) => p.threads.unresolved > 0 },
  { key: "conflicts", label: "Conflicts", tone: "critical", icon: "conflict", open: true, help: "The branch conflicts with its base.", test: (p) => nextStep(p).key === "conflicts" },
  { key: "ready", label: "Ready to merge", tone: "good", icon: "check", open: true, help: "Approved, checks pass, GitHub says it can merge, and nothing it depends on is still open.", test: (p) => nextStep(p).key === "ready" },
  { key: "drafts", label: "Drafts", tone: "neutral", icon: "draft", open: true, help: "Still drafts.", test: (p) => p.draft },
];

// How a list of pull requests can be ordered, here and on a group's page.
// Keys as in model.ts's LIST_SORTS, which the server checks against.
export const SORTS: Record<string, { name: string; compare: (a: PR, b: PR) => number }> = {
  attention: { name: "Needs attention", compare: (a, b) => nextStep(a).rank - nextStep(b).rank || b.updatedAt.localeCompare(a.updatedAt) },
  updated: { name: "Recently updated", compare: (a, b) => b.updatedAt.localeCompare(a.updatedAt) },
  created: { name: "Newest", compare: (a, b) => b.createdAt.localeCompare(a.createdAt) },
  number: { name: "Number", compare: (a, b) => a.repo.localeCompare(b.repo) || b.number - a.number },
  size: { name: "Largest", compare: (a, b) => b.additions + b.deletions - (a.additions + a.deletions) },
};
export const sortOptions = (now: string) =>
  Object.entries(SORTS).map(([k, s]) => `<option value="${k}"${k === now ? " selected" : ""}>${s.name}</option>`).join("");

// The filters in force, as removable chips. `clear` is the change that removes one.
export function activeChips(f: Filters): { label: string; icon: string; clear: Partial<Filters> }[] {
  const out: { label: string; icon: string; clear: Partial<Filters> }[] = [];
  for (const h of f.hide) out.push({ label: h === "drafts" ? "Drafts hidden" : "Bots hidden", icon: h === "drafts" ? "draft" : "bot", clear: { hide: f.hide.filter((x) => x !== h) } });
  for (const r of f.repo) out.push({ label: r, icon: "repo", clear: { repo: f.repo.filter((x) => x !== r) } });
  if (f.ci) out.push({ label: `CI: ${CI[f.ci] ?? f.ci}`, icon: "check", clear: { ci: "" } });
  if (f.review) out.push({ label: `Review: ${REVIEW[f.review] ?? f.review}`, icon: "eye", clear: { review: "" } });
  for (const s of f.step) out.push({ label: `Next: ${STEPS[s]?.name ?? s}`, icon: STEPS[s]?.icon ?? "dot", clear: { step: f.step.filter((x) => x !== s) } });
  for (const a of f.author) out.push({ label: `Author: ${a}`, icon: "user", clear: { author: f.author.filter((x) => x !== a) } });
  for (const l of f.label) out.push({ label: `Label: ${l}`, icon: "tag", clear: { label: f.label.filter((x) => x !== l) } });
  if (f.age) out.push({ label: AGE[f.age] ?? f.age, icon: "clock", clear: { age: "" } });
  return out;
}
export const filterCount = (f: Filters) => activeChips(f).length;
export const NO_FILTERS: Partial<Filters> = { hide: [], repo: [], ci: "", review: "", step: [], author: [], label: [], age: "" };

// A link to the list with some filters set, keeping what you hide, how you sort and
// how you group; any other filter is cleared.
export function prsHref(patch: Partial<Filters>): string {
  const s = savedFilters();
  const q = toQuery({ ...DEFAULTS, hide: s.hide, sort: s.sort, by: s.by, ...patch });
  return `/prs${q ? `?${q}` : ""}`;
}
