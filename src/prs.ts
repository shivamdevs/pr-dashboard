// Pull requests for the tracked repositories, read through GitHub's search so
// one query covers many repositories, then reduced to what the page shows.
import { graphql } from "./github";
import type { Tracked } from "./store";

export type PrState = "open" | "merged" | "closed";
export type Who = "mine" | "all";
type Check = { name: string; status: "pass" | "fail" | "pending" | "cancelled" | "skip" | "neutral"; url: string | null; at: string | null };

export type PullRequest = {
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  state: PrState;
  draft: boolean;
  author: { login: string; avatar: string | null; bot: boolean };
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  base: string;
  head: string;
  /** The repository the head branch lives in: another one for a PR from a fork. */
  headRepo: string | null;
  additions: number;
  deletions: number;
  files: number;
  labels: { name: string; color: string }[];
  review: {
    decision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
    reviews: { login: string; avatar: string | null; state: string; at: string | null }[];
    requested: { name: string; avatar: string | null; team: boolean }[];
  };
  ci: {
    state: "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | "EXPECTED" | null;
    total: number;
    /** Older runs of a check on the same commit (re-runs, cancelled duplicates), left out of `checks`. */
    superseded: number;
    counts: Record<Check["status"], number>;
    checks: Check[];
  };
  comments: number;
  threads: { total: number; unresolved: number };
  merge: { mergeable: string; status: string; autoMerge: boolean };
  /** When the latest commit was made. */
  pushedAt: string | null;
  /** Only the list's fields so far: review, CI, threads and merge state are still to come. */
  partial?: boolean;
  /** How current the details are: fresh, stale (older ones shown, newer on the way) or none. */
  detail?: "fresh" | "stale" | "none";
};

// Everything the page shows about one pull request; shared by the search and by lookups by number.
const FIELDS = `
fragment F on PullRequest {
  number title url isDraft state createdAt updatedAt mergedAt closedAt
  author { __typename login avatarUrl }
  repository { nameWithOwner }
  baseRefName headRefName headRepository { nameWithOwner } additions deletions changedFiles
  mergeable mergeStateStatus reviewDecision totalCommentsCount
  autoMergeRequest { enabledAt }
  labels(first: 10) { nodes { name color } }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename
    ... on User { login avatarUrl } ... on Team { name } ... on Bot { login avatarUrl } ... on Mannequin { login avatarUrl } } } }
  latestOpinionatedReviews(first: 20) { nodes { author { login avatarUrl } state submittedAt } }
  reviewThreads(first: 100) { totalCount nodes { isResolved } }
  commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state contexts(first: 100) { totalCount nodes { __typename
    ... on CheckRun { name status conclusion detailsUrl startedAt completedAt checkSuite { workflowRun { workflow { name } } } }
    ... on StatusContext { context state targetUrl createdAt } } } } } } }
}`;

// The list's own fields: cheap, so a whole list comes back in about a second. The rest
// (reviews, threads, CI, merge state) costs ~150 ms a PR and is fetched by number, a few
// PRs at a time, in the order the page asks for.
const LIGHT = `
fragment L on PullRequest {
  number title url isDraft state createdAt updatedAt mergedAt closedAt
  author { __typename login avatarUrl }
  repository { nameWithOwner }
  baseRefName headRefName headRepository { nameWithOwner } additions deletions changedFiles
  labels(first: 10) { nodes { name color } }
}`;

const QUERY = `
query($q: String!, $first: Int!, $after: String) {
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ...L }
  }
}
${LIGHT}`;

const STATE_QUALIFIER: Record<PrState, string> = {
  open: "is:open",
  merged: "is:merged",
  closed: "is:closed is:unmerged",
};
// Open pull requests are listed in full; merged and closed ones, the latest only.
const LIMIT: Record<PrState, number> = { open: 300, merged: 50, closed: 50 };
const PAGE = 100;
const REPOS_PER_QUERY = 12;

const FAIL = new Set(["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

function checkOf(n: any): Check {
  if (n.__typename === "StatusContext") {
    const status = n.state === "SUCCESS" ? "pass" : FAIL.has(n.state) ? "fail" : "pending";
    return { name: n.context, status, url: n.targetUrl, at: n.createdAt ?? null };
  }
  const workflow = n.checkSuite?.workflowRun?.workflow?.name;
  const name = workflow ? `${workflow} / ${n.name}` : n.name;
  let status: Check["status"] = "pending";
  if (n.status === "COMPLETED") {
    if (n.conclusion === "SUCCESS") status = "pass";
    else if (FAIL.has(n.conclusion)) status = "fail";
    else if (n.conclusion === "CANCELLED") status = "cancelled";
    else if (n.conclusion === "SKIPPED") status = "skip";
    else status = "neutral";
  }
  return { name, status, url: n.detailsUrl, at: n.startedAt ?? n.completedAt ?? null };
}

// A commit can carry several runs of the same check: a re-run after a failure, or a run
// cancelled when a newer one started. Only the latest run of each name says where it stands.
function latestRuns(all: Check[]): Check[] {
  const latest = new Map<string, Check>();
  for (const c of all) {
    const had = latest.get(c.name);
    // Newest start wins; without times, the more serious status does.
    if (!had || (c.at ?? "") > (had.at ?? "") || (!c.at && !had.at && ORDER[c.status] < ORDER[had.status])) latest.set(c.name, c);
  }
  return [...latest.values()];
}

// The PR's CI from the latest runs: GitHub's own rollup also counts the superseded ones.
function ciState(checks: Check[], rollup: string | null): PullRequest["ci"]["state"] {
  if (!checks.length) return (rollup as PullRequest["ci"]["state"]) ?? null;
  if (checks.some((c) => c.status === "fail")) return "FAILURE";
  if (checks.some((c) => c.status === "pending")) return "PENDING";
  return "SUCCESS";
}

const ORDER: Record<Check["status"], number> = { fail: 0, pending: 1, cancelled: 2, pass: 3, neutral: 4, skip: 5 };

function normalize(n: any): PullRequest {
  const partial = n.commits === undefined;
  const commit = n.commits?.nodes?.[0]?.commit;
  const rollup = commit?.statusCheckRollup;
  const runs: Check[] = (rollup?.contexts?.nodes ?? []).map(checkOf);
  const checks = latestRuns(runs);
  checks.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name));
  const counts = { pass: 0, fail: 0, pending: 0, cancelled: 0, skip: 0, neutral: 0 };
  for (const c of checks) counts[c.status]++;
  const threads = n.reviewThreads?.nodes ?? [];
  return {
    id: n.url,
    repo: n.repository.nameWithOwner,
    number: n.number,
    title: n.title,
    url: n.url,
    state: n.state === "MERGED" ? "merged" : n.state === "CLOSED" ? "closed" : "open",
    draft: n.isDraft,
    author: {
      login: n.author?.login ?? "ghost",
      avatar: n.author?.avatarUrl ?? null,
      bot: n.author?.__typename === "Bot" || /\[bot\]$|-bot$/i.test(n.author?.login ?? ""),
    },
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    mergedAt: n.mergedAt,
    closedAt: n.closedAt,
    base: n.baseRefName,
    head: n.headRefName,
    headRepo: n.headRepository?.nameWithOwner ?? null,
    additions: n.additions,
    deletions: n.deletions,
    files: n.changedFiles,
    labels: n.labels?.nodes ?? [],
    review: {
      decision: n.reviewDecision ?? null,
      reviews: (n.latestOpinionatedReviews?.nodes ?? []).map((r: any) => ({
        login: r.author?.login ?? "ghost",
        avatar: r.author?.avatarUrl ?? null,
        state: r.state,
        at: r.submittedAt,
      })),
      requested: (n.reviewRequests?.nodes ?? [])
        .map((r: any) => r.requestedReviewer)
        .filter(Boolean)
        .map((r: any) =>
          r.__typename === "Team"
            ? { name: r.name, avatar: null, team: true }
            : { name: r.login, avatar: r.avatarUrl ?? null, team: false },
        ),
    },
    ci: {
      state: ciState(checks, rollup?.state ?? null),
      total: (rollup?.contexts?.totalCount ?? 0) - (runs.length - checks.length),
      superseded: runs.length - checks.length,
      counts,
      checks,
    },
    comments: n.totalCommentsCount ?? 0,
    threads: {
      total: n.reviewThreads?.totalCount ?? 0,
      unresolved: threads.filter((t: any) => !t.isResolved).length,
    },
    merge: { mergeable: n.mergeable ?? "UNKNOWN", status: n.mergeStateStatus ?? "UNKNOWN", autoMerge: !!n.autoMergeRequest },
    pushedAt: commit?.committedDate ?? null,
    ...(partial ? { partial: true } : {}),
  };
}

async function search(account: string, q: string, limit: number): Promise<PullRequest[]> {
  const out: PullRequest[] = [];
  let after: string | null = null;
  do {
    type Page = { search: { pageInfo: { hasNextPage: boolean; endCursor: string }; nodes: any[] } };
    const page: Page = await graphql<Page>(account, QUERY, { q, first: PAGE, after }, true);
    out.push(...page.search.nodes.filter((n) => n?.number).map(normalize));
    after = page.search.pageInfo.hasNextPage ? page.search.pageInfo.endCursor : null;
  } while (after && out.length < limit);
  return out.slice(0, limit);
}

export type PrResult = { prs: PullRequest[]; errors: { account: string; repos: string[]; message: string }[] };

export async function pullRequests(tracked: Tracked[], state: PrState, who: Who, authors: string[]): Promise<PrResult> {
  const byAccount = Map.groupBy(tracked, (t) => t.account);
  const jobs: Promise<PullRequest[] | { error: PrResult["errors"][number] }>[] = [];
  const authorQ = who === "mine" ? authors.map((a) => `author:${a}`).join(" ") : "";
  for (const [account, list] of byAccount) {
    for (let i = 0; i < list.length; i += REPOS_PER_QUERY) {
      const repos = list.slice(i, i + REPOS_PER_QUERY).map((t) => t.repo);
      const q = ["is:pr", STATE_QUALIFIER[state], authorQ, ...repos.map((r) => `repo:${r}`), "sort:updated-desc"]
        .filter(Boolean)
        .join(" ");
      jobs.push(
        search(account, q, LIMIT[state]).catch((e: Error) => ({ error: { account, repos, message: e.message } })),
      );
    }
  }
  const prs = new Map<string, PullRequest>();
  const errors: PrResult["errors"] = [];
  for (const r of await Promise.all(jobs)) {
    if ("error" in r) errors.push(r.error);
    else for (const pr of r) prs.set(pr.id, pr);
  }
  return { prs: [...prs.values()], errors };
}

// ---------------------------------------------------------------- details --

// The details of every PR seen, by lowercase owner/repo#number. Lists, groups and the MCP
// tools all read them from here, so a PR is fetched once however many views show it.
const details = new Map<string, { pr: PullRequest; at: number }>();
const pending = new Map<string, Promise<unknown>>();
const why = new Map<string, string>();
const keyOf = (ref: string) => ref.toLowerCase();
export const refOfPr = (p: PullRequest) => `${p.repo}#${p.number}`;
// Every PR whose details have been read, for working out what depends on what.
export const knownPrs = () => [...details.values()].map((d) => d.pr);
const DETAIL_BATCH = 8;

// Still settling: CI running, or GitHub not done working out whether it can merge. Those
// change without the PR's updatedAt moving, so they're fetched again sooner.
const settling = (p: PullRequest) =>
  p.state === "open" && (p.ci.state === "PENDING" || p.ci.state === "EXPECTED" || p.merge.mergeable === "UNKNOWN" || p.merge.status === "UNKNOWN");

// `openAge`: how long an open PR's details count as current. Resolving a review thread, or
// a review being dismissed, doesn't move updatedAt either, so an explicit refresh asks for
// a much shorter age than the default.
export function detailStatus(light: PullRequest, openAge = 10 * 60_000): "fresh" | "stale" | "none" {
  const d = details.get(keyOf(refOfPr(light)));
  if (!d) return "none";
  if (d.pr.updatedAt < light.updatedAt || d.pr.state !== light.state) return "stale";
  // A merged or closed PR doesn't change; an open one can (a base branch moving on, a
  // check re-run) without its updatedAt moving, so it's read again after a while.
  if (d.pr.state !== "open") return "fresh";
  const age = Date.now() - d.at;
  if (settling(d.pr) ? age > 30_000 : age > openAge) return "stale";
  return "fresh";
}

// A list's PR with the details known so far (perhaps older), and how current they are.
export function withDetails(light: PullRequest, openAge?: number): PullRequest {
  const d = details.get(keyOf(refOfPr(light)));
  const detail = detailStatus(light, openAge);
  if (!d) return { ...light, detail };
  const { partial: _partial, ...known } = d.pr;
  const listed = {
    title: light.title, draft: light.draft, state: light.state, author: light.author, updatedAt: light.updatedAt,
    mergedAt: light.mergedAt, closedAt: light.closedAt, base: light.base, head: light.head, headRepo: light.headRepo,
    additions: light.additions, deletions: light.deletions, files: light.files, labels: light.labels,
  };
  return { ...known, ...(d.pr.updatedAt > light.updatedAt ? {} : listed), detail };
}

// Details for these PRs: from the cache when younger than `maxAge`, else fetched, a few
// PRs a query and several queries at once. A PR already on its way is waited for, not
// asked for twice.
export async function detailsFor(
  refs: string[],
  accountsFor: (repo: string) => string[],
  maxAge = 15_000,
): Promise<{ prs: PullRequest[]; missing: { ref: string; message: string }[] }> {
  const wanted = [...new Map(refs.filter((r) => REF.test(r)).map((r) => [keyOf(r), r])).values()];
  const old = wanted.filter((r) => {
    const d = details.get(keyOf(r));
    return !d || Date.now() - d.at > maxAge;
  });
  const waits = old.filter((r) => pending.has(keyOf(r))).map((r) => pending.get(keyOf(r))!);
  const ask = old.filter((r) => !pending.has(keyOf(r)));
  for (let i = 0; i < ask.length; i += DETAIL_BATCH) {
    const chunk = ask.slice(i, i + DETAIL_BATCH);
    const job = byRefs(chunk, accountsFor)
      .then((res) => {
        const at = Date.now();
        for (const pr of res.prs) {
          details.set(keyOf(refOfPr(pr)), { pr, at });
          why.delete(keyOf(refOfPr(pr)));
        }
        for (const m of res.missing) why.set(keyOf(m.ref), m.message);
      })
      .catch((e: Error) => {
        for (const r of chunk) why.set(keyOf(r), e.message);
      })
      .finally(() => {
        for (const r of chunk) pending.delete(keyOf(r));
      });
    for (const r of chunk) pending.set(keyOf(r), job);
    waits.push(job);
  }
  await Promise.all(waits);
  const prs: PullRequest[] = [];
  const missing: { ref: string; message: string }[] = [];
  for (const r of wanted) {
    const d = details.get(keyOf(r));
    if (d) prs.push(d.pr);
    else missing.push({ ref: r, message: why.get(keyOf(r)) ?? "couldn't be read" });
  }
  return { prs, missing };
}

// Pull requests by `owner/repo#number`, whatever their state: for groups, whose PRs may be
// merged, closed or in repositories nobody tracks. Each one is read with the first account
// in `accountsFor(repo)` that can see it.
export const REF = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/;
const REFS_PER_QUERY = 30;

export async function byRefs(
  refs: string[],
  accountsFor: (repo: string) => string[],
): Promise<{ prs: PullRequest[]; missing: { ref: string; message: string }[] }> {
  const found = new Map<string, PullRequest>();
  const why = new Map<string, string>();
  let left = [...new Set(refs.filter((r) => REF.test(r)))];
  for (let attempt = 0; left.length; attempt++) {
    const byAccount = new Map<string, string[]>();
    for (const ref of left) {
      const account = accountsFor(ref.split("#")[0])[attempt];
      if (account) byAccount.set(account, [...(byAccount.get(account) ?? []), ref]);
    }
    if (!byAccount.size) break;
    const jobs: Promise<void>[] = [];
    for (const [account, list] of byAccount) {
      for (let i = 0; i < list.length; i += REFS_PER_QUERY) {
        const chunk = list.slice(i, i + REFS_PER_QUERY);
        jobs.push(
          lookup(account, chunk)
            .then((prs) => {
              for (const [ref, pr] of prs) found.set(ref, pr);
              for (const ref of chunk) if (!prs.has(ref)) why.set(ref, `${account} can't see it`);
            })
            .catch((e: Error) => {
              for (const ref of chunk) why.set(ref, e.message);
            }),
        );
      }
    }
    await Promise.all(jobs);
    left = left.filter((r) => !found.has(r) && byAccount.size);
    if (left.every((r) => !accountsFor(r.split("#")[0])[attempt + 1])) break;
  }
  const missing = [...new Set(refs)].filter((r) => !found.has(r)).map((ref) => ({ ref, message: why.get(ref) ?? "not a pull request reference" }));
  return { prs: [...found.values()], missing };
}

async function lookup(account: string, refs: string[]): Promise<Map<string, PullRequest>> {
  const byRepo = Map.groupBy(refs, (r) => r.split("#")[0]);
  const parts: string[] = [];
  const keys: [string, string, string][] = []; // [repo alias, pr alias, ref]
  let r = 0;
  for (const [repo, list] of byRepo) {
    const [owner, name] = repo.split("/");
    const prs = list.map((ref, i) => {
      keys.push([`r${r}`, `p${i}`, ref]);
      return `p${i}: pullRequest(number: ${Number(ref.split("#")[1])}) { ...F }`;
    });
    parts.push(`r${r}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${prs.join(" ")} }`);
    r++;
  }
  const data = await graphql<Record<string, Record<string, any> | null>>(account, `query { ${parts.join("\n")} }\n${FIELDS}`, {});
  const out = new Map<string, PullRequest>();
  for (const [ra, pa, ref] of keys) {
    const node = data?.[ra]?.[pa];
    if (node?.number) out.set(ref, normalize(node));
  }
  return out;
}
