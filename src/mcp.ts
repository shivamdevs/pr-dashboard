// An MCP (Model Context Protocol) server, so Claude and other agents can read your pull
// requests and manage groups: Streamable HTTP at /mcp, answering each JSON-RPC message
// with plain JSON (no event stream, no sessions). src/mcp-stdio.ts bridges it to stdio.
import type { PrResult, PrState, PullRequest, Who } from "./prs";
import { createGroup, deleteGroup, groups, needs, tracked, updateGroup, type Group } from "./store";
import {
  ciView, dependencies, GROUP_SORTS, groupSort, groupStats, isBot, mergeOrder, neededBy, needsYou, nextStep, parseRefs, refOf, reviewView,
  sameRef, suggestGroups, type PR,
} from "./web/model";

export type McpDeps = {
  version: string;
  prs: (state: PrState, who: Who) => Promise<PrResult>;
  byRefs: (refs: string[]) => Promise<{ prs: PullRequest[]; missing: { ref: string; message: string }[] }>;
  /** Work out what depends on what again, after reading PRs. */
  relink: () => Promise<unknown>;
  setNeeds: (pr: string, patch: { add?: string[]; remove?: string[] }) => Promise<unknown>;
};

type Json = Record<string, any>;
type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (args: Json, ctx: Ctx) => Promise<unknown>;
};
type Ctx = McpDeps & { origin: string };

class ToolError extends Error {}

const INSTRUCTIONS = `pr-dashboard tracks the user's GitHub pull requests across accounts and repositories, and keeps
"groups": pull requests made for one change, often across repositories (an API PR, the web PR
that uses it, the docs PR). Use list_pull_requests to find PRs, suggest_groups for likely groups,
and the group tools to keep groups up to date. Pull requests are written owner/repo#number or as
GitHub URLs. A group's progress is merged PRs out of those still meant to land (closed ones don't
count). A PR can depend on others: the one its branch is stacked on (found by itself) and ones set
with set_dependencies, in any repository; until they merge, its next step is to merge them first.
Groups can be archived when done; delete_group can't be undone, so prefer archiving.`;

// ------------------------------------------------------------- shaping --

const asPr = (p: PullRequest) => p as unknown as PR;

function prLine(p: PullRequest, groupsOf?: Map<string, string[]>) {
  const pr = asPr(p);
  return {
    ref: refOf(pr),
    title: p.title,
    url: p.url,
    state: p.state,
    draft: p.draft,
    author: p.author.login,
    branch: p.head,
    base: p.base,
    next_step: nextStep(pr).label,
    needs_you: needsYou(pr),
    review: reviewView(pr).label,
    ci: ciView(pr).label,
    unresolved_threads: p.threads.unresolved,
    changes: `+${p.additions} -${p.deletions} in ${p.files} files`,
    labels: p.labels.map((l) => l.name),
    updated_at: p.updatedAt,
    ...(p.mergedAt ? { merged_at: p.mergedAt } : {}),
    ...(dependencies(pr).length
      ? { depends_on: dependencies(pr).map((d) => ({ ref: d.ref, state: d.pr?.state ?? "unknown", why: d.stacked ? "stacked on its branch" : "set by hand" })) }
      : {}),
    ...(neededBy(pr).length ? { needed_by: neededBy(pr) } : {}),
    ...(groupsOf ? { groups: groupsOf.get(refOf(pr).toLowerCase()) ?? [] } : {}),
  };
}

async function groupView(g: Group, ctx: Ctx, detail: boolean) {
  const inside = new Set(g.prs.map((r) => r.toLowerCase()));
  // What its PRs depend on may be outside the group: read those too, for whether they merged.
  const outside = (await needs()).filter((x) => inside.has(x.pr.toLowerCase()) && !inside.has(x.on.toLowerCase())).map((x) => x.on);
  const [found] = await Promise.all([
    g.prs.length ? ctx.byRefs(g.prs) : { prs: [], missing: [] },
    outside.length ? ctx.byRefs(outside) : undefined,
  ]);
  await ctx.relink();
  const byRef = new Map(found.prs.map((p) => [`${p.repo}#${p.number}`.toLowerCase(), p]));
  const stats = groupStats(g, (ref) => byRef.get(ref.toLowerCase()) as unknown as PR | undefined, false);
  const open = stats.prs.filter((p) => p.state === "open");
  return {
    id: g.id,
    name: g.name,
    description: g.description,
    archived: g.archived,
    url: `${ctx.origin}/groups/${encodeURIComponent(g.id)}`,
    status: stats.status.label,
    progress: `${stats.merged} of ${g.prs.length - stats.closed} merged`,
    counts: { total: g.prs.length, open: stats.open, merged: stats.merged, closed: stats.closed, need_you: stats.needYou, failing: stats.failing, ready_to_merge: stats.ready },
    repositories: stats.repos,
    ...(detail
      ? {
          merge_order: mergeOrder(open).map(refOf),
          shown_by: groupSort(g, stats.prs),
          pull_requests: stats.prs.map((p) => prLine(p as unknown as PullRequest)),
          not_found: found.missing.map((m) => ({ ref: m.ref, why: m.message })),
          created_at: g.createdAt,
          updated_at: g.updatedAt,
        }
      : { whats_left: open.map((p) => `${refOf(p)}: ${nextStep(p).label}`) }),
  };
}

// A group by id, or by name (case ignored).
async function findGroup(key: unknown): Promise<Group> {
  if (typeof key !== "string" || !key.trim()) throw new ToolError("Say which group: its id or its name.");
  const all = await groups();
  const k = key.trim().toLowerCase();
  const g = all.find((x) => x.id.toLowerCase() === k) ?? all.find((x) => x.name.toLowerCase() === k);
  if (!g) {
    const names = all.filter((x) => !x.archived).map((x) => `${x.name} (${x.id})`);
    throw new ToolError(`No group "${key}". Groups: ${names.join(", ") || "none yet"}.`);
  }
  return g;
}

function refs(v: unknown, what: string): string[] {
  if (v === undefined) return [];
  const list = Array.isArray(v) ? v : [v];
  if (list.some((x) => typeof x !== "string")) throw new ToolError(`${what}: give a list of owner/repo#number or pull request URLs.`);
  const { refs, bad } = parseRefs(list.join("\n"));
  if (bad.length) throw new ToolError(`${what}: not pull requests: ${bad.join(", ")}. Write owner/repo#number or a GitHub pull request URL.`);
  if (refs.length > 200) throw new ToolError(`${what}: at most 200 at once.`);
  return refs;
}

function str(v: unknown, what: string, max: number, required = false): string | undefined {
  if (v === undefined || v === null) {
    if (required) throw new ToolError(`${what} is required.`);
    return undefined;
  }
  if (typeof v !== "string") throw new ToolError(`${what} must be text.`);
  if (v.length > max) throw new ToolError(`${what} is longer than ${max} characters.`);
  const t = v.trim();
  if (required && !t) throw new ToolError(`${what} can't be empty.`);
  return t;
}

const GROUP = { type: "string", description: "The group's id or its exact name (case ignored)." };
const PRS = {
  type: "array",
  items: { type: "string" },
  description: "Pull requests as owner/repo#number or GitHub pull request URLs. Any state, any repository the user's accounts can read.",
};

// --------------------------------------------------------------- tools --

const TOOLS: Tool[] = [
  {
    name: "list_groups",
    title: "List groups",
    description: "Lists the groups of pull requests with their status, progress and what each open PR needs next.",
    inputSchema: { type: "object", properties: { include_archived: { type: "boolean", description: "Include archived groups (default false)." } } },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async (a, ctx) => {
      const all = (await groups()).filter((g) => a.include_archived || !g.archived);
      return { groups: await Promise.all(all.map((g) => groupView(g, ctx, false))) };
    },
  },
  {
    name: "get_group",
    title: "Get a group",
    description: "One group in full: every pull request (in the group's custom order) with its state, review, CI, next step and what it depends on, the order to merge the open ones in, and references that couldn't be found.",
    inputSchema: { type: "object", properties: { group: GROUP }, required: ["group"] },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async (a, ctx) => groupView(await findGroup(a.group), ctx, true),
  },
  {
    name: "create_group",
    title: "Create a group",
    description: "Creates a group, optionally with pull requests in it. Returns the new group and its id.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short name, e.g. the feature or ticket (at most 120 characters)." },
        description: { type: "string", description: "Optional: what the change is (at most 2000 characters)." },
        pull_requests: PRS,
      },
      required: ["name"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (a, ctx) => {
      const g = await createGroup({ name: str(a.name, "name", 120, true)!, description: str(a.description, "description", 2000), prs: refs(a.pull_requests, "pull_requests") });
      return groupView(g, ctx, true);
    },
  },
  {
    name: "add_to_group",
    title: "Add pull requests to a group",
    description: "Adds pull requests to a group. Ones already in it are skipped.",
    inputSchema: { type: "object", properties: { group: GROUP, pull_requests: PRS }, required: ["group", "pull_requests"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      const add = refs(a.pull_requests, "pull_requests");
      if (!add.length) throw new ToolError("pull_requests is empty.");
      const g = await updateGroup((await findGroup(a.group)).id, { add });
      return groupView(g!, ctx, true);
    },
  },
  {
    name: "remove_from_group",
    title: "Remove pull requests from a group",
    description: "Takes pull requests out of a group. The pull requests themselves are not touched.",
    inputSchema: { type: "object", properties: { group: GROUP, pull_requests: PRS }, required: ["group", "pull_requests"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      const remove = refs(a.pull_requests, "pull_requests");
      if (!remove.length) throw new ToolError("pull_requests is empty.");
      const g = await updateGroup((await findGroup(a.group)).id, { remove });
      return groupView(g!, ctx, true);
    },
  },
  {
    name: "update_group",
    title: "Rename, describe, reorder or archive a group",
    description: "Changes a group's name or description, the order of its pull requests or how its page sorts them, or archives it (archived: true) or brings it back (archived: false).",
    inputSchema: {
      type: "object",
      properties: {
        group: GROUP,
        name: { type: "string", description: "New name." },
        description: { type: "string", description: "New description (empty clears it)." },
        archived: { type: "boolean", description: "true to archive, false to bring it back." },
        order: { ...PRS, description: "The group's custom order: its pull requests, first to last. Any left out follow, in the order they had. Also makes the page show the custom order, unless sort says otherwise." },
        sort: { type: "string", enum: GROUP_SORTS, description: "How the group's page orders its pull requests. merge: dependencies first. custom: the custom order." },
      },
      required: ["group"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      if (a.archived !== undefined && typeof a.archived !== "boolean") throw new ToolError("archived must be true or false.");
      const patch = { name: str(a.name, "name", 120), description: str(a.description, "description", 2000), archived: a.archived as boolean | undefined, order: undefined as string[] | undefined, sort: a.sort as string | undefined };
      if (patch.sort !== undefined && !GROUP_SORTS.includes(patch.sort)) throw new ToolError(`sort is one of ${GROUP_SORTS.join(", ")}.`);
      const target = await findGroup(a.group);
      if (a.order !== undefined) {
        patch.order = refs(a.order, "order");
        const strangers = patch.order.filter((r) => !target.prs.some((x) => sameRef(x, r)));
        if (strangers.length) throw new ToolError(`order: not in this group: ${strangers.join(", ")}. Add them with add_to_group first.`);
        patch.sort ??= "custom";
      }
      if (patch.name === "") throw new ToolError("name can't be empty.");
      if (patch.name === undefined && patch.description === undefined && patch.archived === undefined && patch.sort === undefined) throw new ToolError("Nothing to change: give name, description, archived, order or sort.");
      const g = await updateGroup(target.id, patch);
      return groupView(g!, ctx, false);
    },
  },
  {
    name: "set_dependencies",
    title: "Set what a pull request depends on",
    description:
      "Sets which pull requests must merge before this one, in any repository; replaces the ones set before (an empty list clears them). The one its branch is stacked on is found by itself: leave it out. Changes only the dashboard, not GitHub.",
    inputSchema: {
      type: "object",
      properties: { pull_request: { type: "string", description: "The pull request that has to wait, as owner/repo#number or its URL." }, depends_on: { ...PRS, description: "The pull requests it waits for, as owner/repo#number or URLs. Empty to clear." } },
      required: ["pull_request", "depends_on"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      const [pr, ...more] = refs(a.pull_request, "pull_request");
      if (!pr || more.length) throw new ToolError("pull_request: give one pull request.");
      if (a.depends_on === undefined) throw new ToolError("depends_on is required (empty to clear).");
      const on = refs(a.depends_on, "depends_on");
      const found = await ctx.byRefs([pr, ...on]);
      const unread = found.missing.filter((m) => !sameRef(m.ref, pr));
      if (unread.length) throw new ToolError(`depends_on: couldn't read ${unread.map((m) => `${m.ref} (${m.message})`).join(", ")}.`);
      const had = (await needs()).filter((x) => sameRef(x.pr, pr)).map((x) => x.on);
      try {
        await ctx.setNeeds(pr, { add: on, remove: had.filter((r) => !on.some((x) => sameRef(x, r))) });
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
      const p = found.prs.find((x) => sameRef(refOf(asPr(x)), pr));
      return p ? prLine(p) : { ref: pr, depends_on: on };
    },
  },
  {
    name: "delete_group",
    title: "Delete a group",
    description: "Deletes a group for good (its pull requests are not touched). Prefer update_group with archived: true. Returns what was deleted, so it can be recreated.",
    inputSchema: { type: "object", properties: { group: GROUP }, required: ["group"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run: async (a) => {
      const g = await findGroup(a.group);
      await deleteGroup(g.id);
      return { deleted: { name: g.name, description: g.description, pull_requests: g.prs } };
    },
  },
  {
    name: "list_pull_requests",
    title: "List pull requests",
    description:
      "Pull requests in the tracked repositories, most recently updated first, each with its next step and the groups it's in. Use it to find PRs to group.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", enum: ["open", "merged", "closed"], description: "Default open. merged and closed are the most recent ones." },
        who: { type: "string", enum: ["mine", "all"], description: "mine (default): opened by the user's accounts. all: by anyone." },
        repository: { type: "string", description: "Only this repository (owner/name)." },
        search: { type: "string", description: "Words that must all appear in the title, branch, author, labels or owner/repo#number." },
        ungrouped: { type: "boolean", description: "Only pull requests in no group." },
        include_drafts: { type: "boolean", description: "Default true." },
        include_bots: { type: "boolean", description: "Default false." },
        limit: { type: "number", description: "At most this many (default 50, at most 200)." },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async (a, ctx) => {
      const state = (a.state ?? "open") as PrState;
      const who = (a.who ?? "mine") as Who;
      if (!["open", "merged", "closed"].includes(state)) throw new ToolError("state is open, merged or closed.");
      if (!["mine", "all"].includes(who)) throw new ToolError("who is mine or all.");
      const limit = Math.min(Math.max(Number(a.limit) || 50, 1), 200);
      const result = await ctx.prs(state, who);
      await ctx.relink();
      const groupsOf = new Map<string, string[]>();
      for (const g of await groups()) {
        if (g.archived) continue;
        for (const r of g.prs) groupsOf.set(r.toLowerCase(), [...(groupsOf.get(r.toLowerCase()) ?? []), g.name]);
      }
      const words = String(a.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const repo = String(a.repository ?? "").toLowerCase();
      const prs = result.prs
        .filter((p) => !repo || p.repo.toLowerCase() === repo)
        .filter((p) => a.include_drafts !== false || !p.draft)
        .filter((p) => a.include_bots || !isBot(asPr(p)))
        .filter((p) => !a.ungrouped || !groupsOf.has(refOf(asPr(p)).toLowerCase()))
        .filter((p) => {
          const hay = `${p.title} ${p.head} ${p.author.login} ${p.labels.map((l) => l.name).join(" ")} ${p.repo}#${p.number}`.toLowerCase();
          return words.every((w) => hay.includes(w));
        })
        .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
      return {
        total: prs.length,
        shown: Math.min(prs.length, limit),
        pull_requests: prs.slice(0, limit).map((p) => prLine(p, groupsOf)),
        ...(result.errors.length ? { errors: result.errors.map((e) => `${e.account}: ${e.message}`) } : {}),
      };
    },
  },
  {
    name: "suggest_groups",
    title: "Suggest groups",
    description: "Open pull requests in different repositories that look like one change (same branch name or ticket key like ABC-123), and aren't in a group yet.",
    inputSchema: { type: "object", properties: { who: { type: "string", enum: ["mine", "all"], description: "mine (default) or all." } } },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async (a, ctx) => {
      const who = a.who === "all" ? "all" : "mine";
      const result = await ctx.prs("open", who);
      await ctx.relink();
      const grouped = new Set((await groups()).flatMap((g) => g.prs.map((r) => r.toLowerCase())));
      const suggestions = suggestGroups(result.prs as unknown as PR[], grouped);
      return {
        suggestions: suggestions.map((s) => ({
          name: s.name,
          why: s.why,
          pull_requests: s.prs.map((p) => ({ ref: refOf(p), title: p.title, next_step: nextStep(p).label })),
        })),
      };
    },
  },
  {
    name: "list_repositories",
    title: "List tracked repositories",
    description: "The repositories the dashboard tracks, and the account each is read as.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async () => ({ repositories: (await tracked()).map((t) => ({ repository: t.repo, account: t.account, added_at: t.addedAt })) }),
  },
];

// ------------------------------------------------------------ protocol --

const LATEST = "2025-06-18";

async function handle(msg: Json, ctx: Ctx): Promise<Json | null> {
  const id = msg?.id;
  const reply = (result: Json) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(-32600, "Invalid request");
  // A notification (no id) gets no answer.
  if (id === undefined) return null;
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      // The tools here use nothing newer revisions changed, so take the client's revision.
      const protocolVersion = typeof asked === "string" && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : LATEST;
      return reply({
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "pr-dashboard", title: "PR dashboard", version: ctx.version },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS.map(({ run: _run, ...t }) => t) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${msg.params?.name}`);
      try {
        const out = (await tool.run(msg.params?.arguments ?? {}, ctx)) as Json;
        return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out });
      } catch (e) {
        const message = e instanceof ToolError ? e.message : `Failed: ${(e as Error).message}`;
        if (!(e instanceof ToolError)) console.error(`mcp ${tool.name}:`, e);
        return reply({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    case "resources/list":
      return reply({ resources: [] });
    case "prompts/list":
      return reply({ prompts: [] });
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

// POST /mcp: one JSON-RPC message (or a batch). GET (an event stream) isn't offered.
export function mcpHandler(deps: McpDeps) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }
    const ctx: Ctx = { ...deps, origin: new URL(req.url).origin };
    const replies = (await Promise.all((Array.isArray(body) ? body : [body]).map((m) => handle(m as Json, ctx)))).filter(Boolean);
    if (!replies.length) return new Response(null, { status: 202 });
    return Response.json(Array.isArray(body) ? replies : replies[0], { headers: { "Cache-Control": "no-store" } });
  };
}
