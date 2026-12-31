// What the server sends, and what each pull request's state means for the person
// reading the page: review, CI, merge state and the next step.
import { ago, plural, type Tone } from "./format";

export type Check = { name: string; status: "pass" | "fail" | "pending" | "cancelled" | "skip" | "neutral"; url: string | null; at: string | null };
export type PR = {
  id: string; repo: string; number: number; title: string; url: string;
  state: "open" | "merged" | "closed"; draft: boolean;
  author: { login: string; avatar: string | null; bot?: boolean };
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
  /** Only the list's fields so far: review, CI, threads and merge state are on their way. */
  partial?: boolean;
  /** How current the details are: fresh, stale (older ones shown) or none. */
  detail?: "fresh" | "stale" | "none";
};
export type Account = { login: string; active: boolean; scopes: string; ok: boolean };
export type Tracked = { repo: string; account: string; addedAt: string };
export type Owner = { login: string; kind: "user" | "org" | "shared"; avatar: string | null };
export type Repo = { name: string; private: boolean; archived: boolean; fork: boolean; pushedAt: string; description: string | null };
export type Group = { id: string; name: string; description: string; prs: string[]; createdAt: string; updatedAt: string; archived: boolean };
export type View = { tone: Tone; icon: string; label: string };

export const isBot = (p: PR) => !!p.author.bot || /\[bot\]$|-bot$/i.test(p.author.login);

const LOADING: View = { tone: "neutral", icon: "clock", label: "Loading" };
// Still to come for an open PR; a merged or closed one already says what matters.
const waiting = (p: PR) => !!p.partial && p.state === "open";

export function reviewView(p: PR): View {
  if (waiting(p)) return LOADING;
  const d = p.review.decision;
  if (d === "APPROVED") return { tone: "good", icon: "check", label: "Approved" };
  if (d === "CHANGES_REQUESTED") return { tone: "critical", icon: "x", label: "Changes requested" };
  if (d === "REVIEW_REQUIRED") return { tone: "warning", icon: "dot", label: "Review required" };
  if (p.review.reviews.some((r) => r.state === "APPROVED")) return { tone: "good", icon: "check", label: "Approved" };
  return { tone: "neutral", icon: "minus", label: "No review needed" };
}

export function ciView(p: PR): View {
  if (waiting(p)) return LOADING;
  const s = p.ci.state;
  if (s === "SUCCESS") return { tone: "good", icon: "check", label: "Passing" };
  if (s === "FAILURE" || s === "ERROR") return { tone: "critical", icon: "x", label: "Failing" };
  if (s === "PENDING" || s === "EXPECTED") return { tone: "warning", icon: "clock", label: "Running" };
  return { tone: "neutral", icon: "minus", label: "No checks" };
}

export function mergeView(p: PR): View {
  if (p.state === "merged") return { tone: "merged", icon: "merged", label: `Merged ${ago(p.mergedAt)}` };
  if (p.state === "closed") return { tone: "neutral", icon: "closed", label: `Closed ${ago(p.closedAt)}` };
  if (waiting(p)) return LOADING;
  if (p.draft) return { tone: "neutral", icon: "draft", label: "Draft" };
  if (p.merge.mergeable === "CONFLICTING" || p.merge.status === "DIRTY") return { tone: "critical", icon: "conflict", label: "Conflicts" };
  switch (p.merge.status) {
    case "CLEAN":
    case "HAS_HOOKS":
      return { tone: "good", icon: "check", label: "Mergeable" };
    case "BEHIND":
      return { tone: "warning", icon: "dot", label: "Behind base" };
    case "BLOCKED":
      return { tone: "warning", icon: "dot", label: "Blocked" };
    case "UNSTABLE":
      return { tone: "serious", icon: "dot", label: "Unstable" };
    case "DRAFT":
      return { tone: "neutral", icon: "draft", label: "Draft" };
    default:
      return { tone: "neutral", icon: "clock", label: "Checking" };
  }
}

// The next steps, most pressing first; `rank` orders the "Needs attention" sort.
export const STEPS: Record<string, { tone: Tone; icon: string; name: string; rank: number; help: string }> = {
  conflicts: { tone: "critical", icon: "conflict", name: "Resolve conflicts", rank: 0, help: "The branch conflicts with its base. Merge or rebase it." },
  ci: { tone: "critical", icon: "x", name: "Fix CI", rank: 0, help: "At least one check failed on the latest commit." },
  changes: { tone: "critical", icon: "x", name: "Address changes", rank: 1, help: "A reviewer asked for changes." },
  threads: { tone: "serious", icon: "thread", name: "Resolve threads", rank: 2, help: "Review threads are still open." },
  ready: { tone: "good", icon: "check", name: "Merge it", rank: 2, help: "Approved, checks pass and GitHub says it can merge." },
  request: { tone: "serious", icon: "dot", name: "Request a review", rank: 3, help: "A review is required but nobody has been asked yet." },
  behind: { tone: "warning", icon: "dot", name: "Update branch", rank: 3, help: "The base branch moved on and the rules want the branch up to date." },
  running: { tone: "warning", icon: "clock", name: "Wait for CI", rank: 4, help: "Checks are still running or queued." },
  review: { tone: "warning", icon: "dot", name: "Waiting for review", rank: 5, help: "Reviewers have been asked; nothing to do until they answer." },
  blocked: { tone: "warning", icon: "dot", name: "Blocked by rules", rank: 5, help: "Branch protection blocks the merge for a reason GitHub doesn't name here." },
  draft: { tone: "neutral", icon: "draft", name: "Draft", rank: 6, help: "Still a draft; mark it ready for review when it is." },
  checking: { tone: "neutral", icon: "clock", name: "GitHub is checking", rank: 7, help: "GitHub hasn't worked out yet whether it can merge." },
  loading: { tone: "neutral", icon: "clock", name: "Loading", rank: 8, help: "Its review, CI and merge state are on their way." },
  done: { tone: "merged", icon: "merged", name: "Done", rank: 9, help: "Merged or closed." },
};

export type Step = { key: string; tone: Tone; icon: string; label: string; rank: number };
export function nextStep(p: PR): Step {
  const s = (key: string, label = STEPS[key].name): Step => ({ key, tone: STEPS[key].tone, icon: STEPS[key].icon, label, rank: STEPS[key].rank });
  if (p.state === "merged") return { ...s("done"), label: `Merged ${ago(p.mergedAt)}` };
  if (p.state === "closed") return { ...s("done"), tone: "neutral", icon: "closed", label: `Closed ${ago(p.closedAt)}` };
  if (waiting(p)) return s("loading");
  if (p.merge.mergeable === "CONFLICTING" || p.merge.status === "DIRTY") return s("conflicts");
  const failing = p.ci.counts.fail;
  if (ciView(p).label === "Failing") return s("ci", failing ? `Fix ${plural(failing, "failing check")}` : "Fix CI");
  if (p.review.decision === "CHANGES_REQUESTED") return s("changes", "Address requested changes");
  if (p.threads.unresolved) return s("threads", `Resolve ${plural(p.threads.unresolved, "thread")}`);
  if (p.draft) return s("draft", "Draft: mark ready");
  if (ciView(p).label === "Running") return s("running");
  if (p.review.decision === "REVIEW_REQUIRED") return p.review.requested.length || p.review.reviews.length ? s("review") : s("request");
  if (p.merge.status === "BEHIND") return s("behind");
  if (p.merge.status === "BLOCKED") return s("blocked");
  if (p.merge.status === "UNKNOWN" || !p.merge.status) return s("checking");
  return s("ready", p.merge.autoMerge ? "Auto-merge on" : "Merge it");
}

// "Needs you": something to do on the author's side, not waiting on someone else.
const YOURS = new Set(["conflicts", "ci", "changes", "threads", "request", "behind", "ready"]);
export const needsYou = (p: PR) => p.state === "open" && YOURS.has(nextStep(p).key);

// ------------------------------------------------------------- references --

export const refOf = (p: PR) => `${p.repo}#${p.number}`;
export const refUrl = (ref: string) => `https://github.com/${ref.replace("#", "/pull/")}`;
export const sameRef = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// owner/repo#123, a GitHub pull request URL, or one per line / comma.
export function parseRefs(text: string): { refs: string[]; bad: string[] } {
  const refs: string[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    const url = raw.match(/^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i);
    const ref = raw.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/);
    const m = url ?? ref;
    if (m) refs.push(`${m[1]}/${m[2]}#${Number(m[3])}`);
    else bad.push(raw);
  }
  return { refs, bad };
}

// -------------------------------------------------------------- group state --

export type GroupStats = {
  prs: PR[];
  missing: string[];
  open: number;
  merged: number;
  closed: number;
  needYou: number;
  failing: number;
  ready: number;
  waiting: number;
  repos: string[];
  /** Merged out of the PRs still meant to land (closed ones left out). */
  progress: number;
  status: View;
};

export function groupStats(g: Group, find: (ref: string) => PR | undefined, loading: boolean): GroupStats {
  const prs: PR[] = [];
  const missing: string[] = [];
  for (const ref of g.prs) {
    const p = find(ref);
    p ? prs.push(p) : missing.push(ref);
  }
  const open = prs.filter((p) => p.state === "open");
  const merged = prs.filter((p) => p.state === "merged").length;
  const closed = prs.filter((p) => p.state === "closed").length;
  const steps = open.map(nextStep);
  const failing = steps.filter((s) => ["ci", "conflicts", "changes"].includes(s.key)).length;
  const needYou = open.filter(needsYou).length;
  const ready = steps.filter((s) => s.key === "ready").length;
  const waiting = steps.filter((s) => ["review", "running", "blocked", "checking"].includes(s.key)).length;
  const meant = g.prs.length - closed;
  const progress = meant ? merged / meant : 0;
  let status: View;
  if (!g.prs.length) status = { tone: "neutral", icon: "inbox", label: "Empty" };
  else if (missing.length === g.prs.length && loading) status = { tone: "neutral", icon: "clock", label: "Loading" };
  else if (!open.length && !missing.length) status = merged ? { tone: "merged", icon: "merged", label: "Shipped" } : { tone: "neutral", icon: "closed", label: "Closed" };
  else if (failing) status = { tone: "critical", icon: "x", label: `${plural(failing, "PR")} to fix` };
  else if (needYou) status = { tone: "serious", icon: "bolt", label: `${plural(needYou, "PR")} need${needYou === 1 ? "s" : ""} you` };
  else if (waiting) status = { tone: "warning", icon: "clock", label: "Waiting on others" };
  else status = { tone: "neutral", icon: "dot", label: "In progress" };
  return {
    prs, missing, open: open.length, merged, closed, needYou, failing, ready, waiting,
    repos: [...new Set(g.prs.map((r) => r.split("#")[0]))],
    progress, status,
  };
}

// Pull requests that look like one change across repositories: the same branch name,
// or the same ticket key (ABC-123) in the title or branch.
const COMMON = new Set(["main", "master", "develop", "dev", "staging", "production", "prod", "release", "next", "test"]);
export type Suggestion = { key: string; name: string; why: string; prs: PR[] };
export function suggestGroups(prs: PR[], grouped: Set<string>): Suggestion[] {
  const buckets = new Map<string, Suggestion>();
  const add = (key: string, name: string, why: string, p: PR) => {
    const b = buckets.get(key) ?? { key, name, why, prs: [] };
    if (!b.prs.some((x) => x.id === p.id)) b.prs.push(p);
    buckets.set(key, b);
  };
  for (const p of prs) {
    if (p.state !== "open" || isBot(p) || grouped.has(refOf(p).toLowerCase())) continue;
    if (!COMMON.has(p.head.toLowerCase())) add(`b:${p.head.toLowerCase()}`, p.head, "Same branch name", p);
    const keys = new Set<string>();
    for (const m of `${p.title} ${p.head}`.matchAll(/\b([A-Za-z][A-Za-z0-9]{1,9}-\d{1,6})\b/g)) {
      if (/^[A-Z]/.test(m[1]) || /^[a-z]+-\d+$/i.test(m[1])) keys.add(m[1].toUpperCase());
    }
    for (const k of keys) if (!/^(V|RC|BETA|ALPHA|UTF|SHA|ISO|RFC|MD|HTTP|ES|GPT|NODE|PY|PYTHON|K8S|PART|STEP|PHASE)-/.test(k)) add(`t:${k}`, k, "Same ticket key", p);
  }
  const out = [...buckets.values()].filter((b) => b.prs.length >= 2 && new Set(b.prs.map((p) => p.repo)).size >= 2);
  // The same PRs found by branch and by ticket: keep one.
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.prs.length - a.prs.length || (a.key.startsWith("t:") ? -1 : 1))
    .filter((s) => {
      const sig = s.prs.map((p) => p.id).sort().join(" ");
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
}
