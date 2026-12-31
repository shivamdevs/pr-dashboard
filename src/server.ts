// The dashboard's server: the page, plus a small JSON API over the GitHub accounts.
// It listens on 127.0.0.1 (PRDASH_BIND changes that, e.g. 0.0.0.0 in a container)
// and answers only requests addressed to localhost or a name in the hosts file,
// so another site open in the browser can't read pull requests through it.
import index from "./web/index.html";
import { accountSource, GitHubError, listAccounts, rest, restAll, type Account } from "./github";
import { mcpHandler } from "./mcp";
import { running } from "./running";
import { detailsFor, detailStatus, knownPrs, pullRequests, REF, refOfPr, withDetails, type PrResult, type PrState, type Who } from "./prs";
import { changeNeeds, createGroup, deleteGroup, groups, hostsFile, needs, stateFile, track, tracked, untrack, updateGroup, type GroupPatch } from "./store";
import { dependents, GROUP_SORTS, linkPrs, sameRef, useLinks, type Links, type PR } from "./web/model";

const PORT = Number(Bun.env.PORT ?? 4280);

const BIND = Bun.env.PRDASH_BIND ?? "127.0.0.1";

// The release this is: set in the Docker image, else the checkout's tag or commit.
const VERSION = Bun.env.PRDASH_VERSION || await (async () => {
  if (!Bun.which("git")) return "unknown";
  const out = await Bun.$`git -C ${import.meta.dir} describe --tags --always --dirty`.quiet().nothrow();
  return out.exitCode === 0 ? out.stdout.toString().trim() : "unknown";
})();

// ------------------------------------------------------------------ cache --

const cache = new Map<string, { at: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

// One load per key at a time: a second caller waits for the first one's answer.
function reload<T>(key: string, load: () => Promise<T>): Promise<T> {
  let p = inflight.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load()
      .then((value) => {
        cache.set(key, { at: Date.now(), value });
        return value;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

// Fresh within `ttlMs`. With `staleOk`, an older value is answered at once and reloaded
// behind it (the answer carries its own time, so the page knows to ask again).
async function cached<T>(key: string, ttlMs: number, fresh: boolean, load: () => Promise<T>, staleOk = false): Promise<T> {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  if (!fresh && hit && staleOk) {
    reload(key, load).catch((e) => console.error(`refresh ${key}:`, (e as Error).message));
    return hit.value as T;
  }
  return reload(key, load);
}

const forgetPrs = () => {
  for (const key of cache.keys()) if (key.startsWith("prs:")) cache.delete(key);
  for (const key of inflight.keys()) if (key.startsWith("prs:")) inflight.delete(key);
};

const accounts = (fresh = false) => cached<Account[]>("accounts", 5 * 60_000, fresh, listAccounts);

// A list: the PRs' own fields, from one cheap search (about a second), cached 20 s.
async function lightPrs(state: PrState, who: Who, fresh = false) {
  return cached<PrResult & { fetchedAt: string }>(
    `prs:${state}:${who}`,
    20_000,
    fresh,
    async () => {
      const list = await tracked();
      const logins = (await accounts()).filter((a) => a.ok).map((a) => a.login);
      return { ...(await pullRequests(list, state, who, logins)), fetchedAt: new Date().toISOString() };
    },
    true,
  );
}

// A list with whatever details are cached: what the page gets at once. It then asks for
// the details it's missing or that are out of date, a few PRs at a time, what's on screen
// first. On a refresh, an open PR's details older than a minute count as out of date:
// resolving a thread or dismissing a review doesn't change the PR's updatedAt.
async function listPrs(state: PrState, who: Who, fresh = false) {
  const r = await lightPrs(state, who, fresh);
  return { ...r, prs: r.prs.map((p) => withDetails(p, fresh ? 60_000 : undefined)) };
}

// A list with every PR's details current: for the MCP tools, which answer in one go.
async function fullPrs(state: PrState, who: Who) {
  const r = await lightPrs(state, who);
  const old = r.prs.filter((p) => detailStatus(p) !== "fresh");
  // Settling and recently updated first, so a partial answer is the useful part.
  old.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (old.length) await detailsFor(old.map(refOfPr), await accountsFor(), 0);
  return { ...r, prs: r.prs.map((p) => withDetails(p)) };
}

// Which accounts to read a repository with: the one it's tracked with, then the default
// account, then the others.
async function accountsFor() {
  const list = await tracked();
  const logins = (await accounts()).filter((a) => a.ok);
  const active = logins.filter((a) => a.active).map((a) => a.login);
  const others = logins.filter((a) => !a.active).map((a) => a.login);
  return (repo: string) => {
    const own = list.find((t) => t.repo.toLowerCase() === repo.toLowerCase())?.account;
    return [...new Set([...(own ? [own] : []), ...active, ...others])];
  };
}

// Pull requests by reference, in any state: from the details cache, or fetched.
async function prsByRefs(refs: string[], fresh = false) {
  const r = await detailsFor(refs, await accountsFor(), fresh ? 0 : 15_000);
  return { ...r, fetchedAt: new Date().toISOString() };
}

// ----------------------------------------------------------- dependencies --

// Work out again what depends on what, from the PRs read so far and the links made here.
async function relink(): Promise<Links> {
  const links = linkPrs(knownPrs() as unknown as PR[], await needs());
  useLinks(() => links);
  return links;
}

// Add and remove what a PR depends on. Refuses a circle, which could never merge.
async function setNeeds(pr: string, patch: { add?: string[]; remove?: string[] }) {
  const add = patch.add ?? [];
  if (add.some((r) => sameRef(r, pr))) throw new BadRequest("a pull request can't depend on itself");
  const drop = new Set((patch.remove ?? []).map((r) => r.toLowerCase()));
  const kept = (await needs()).filter((n) => !(sameRef(n.pr, pr) && drop.has(n.on.toLowerCase())));
  const after = dependents(pr, linkPrs(knownPrs() as unknown as PR[], kept));
  const circle = add.find((r) => after.has(r.toLowerCase()));
  if (circle) throw new BadRequest(`${circle} already depends on ${pr}, so ${pr} can't depend on it too`);
  const list = await changeNeeds(pr, patch);
  await relink();
  return list;
}

// ----------------------------------------------------------------- guards --

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)(:\d+)?$/i;

// Names in the hosts file or PRDASH_HOSTS count as local too. Only listed names: an
// attacker's page that rebinds its own name to 127.0.0.1 still gets refused.
let extra = { at: 0, names: new Set<string>() };
async function isLocalHost(host: string): Promise<boolean> {
  if (LOCAL.test(host)) return true;
  if (Date.now() - extra.at > 2000) {
    const text = await Bun.file(hostsFile).text().catch(() => "");
    const names = `${text} ${Bun.env.PRDASH_HOSTS ?? ""}`.split(/[\s,]+/).filter(Boolean);
    extra = { at: Date.now(), names: new Set(names.map((h) => h.toLowerCase())) };
  }
  return extra.names.has(host.toLowerCase().replace(/:\d+$/, ""));
}

class BadRequest extends Error {}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

type Handler = (req: Request & { params?: Record<string, string> }, url: URL) => Promise<Response>;

// Local requests only; a change must come from this page (same origin, JSON body).
function api(handler: Handler) {
  return async (req: Request & { params?: Record<string, string> }) => {
    const host = req.headers.get("host") ?? "";
    if (!(await isLocalHost(host))) return json({ error: "not a local request" }, 403);
    if (req.method !== "GET") {
      const origin = req.headers.get("origin");
      if (origin !== `http://${host}` && origin !== `https://${host}`) return json({ error: "cross-origin change refused" }, 403);
      if (!req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "send JSON" }, 415);
    }
    try {
      return await handler(req, new URL(req.url));
    } catch (e) {
      if (e instanceof BadRequest) return json({ error: e.message }, 400);
      if (e instanceof GitHubError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: (e as Error).message ?? "unexpected error" }, 500);
    }
  };
}

async function signedIn(login: string | null): Promise<string> {
  if (!login) throw new BadRequest("say which account");
  const list = await accounts();
  if (!list.some((a) => a.login === login)) throw new BadRequest(`${login} isn't one of the signed-in accounts`);
  return login;
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const text = (v: unknown, what: string, max: number) => {
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new BadRequest(`${what} must be text`);
  if (v.length > max) throw new BadRequest(`${what} is longer than ${max} characters`);
  return v.trim();
};
const refList = (v: unknown, what: string) => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((r) => typeof r !== "string" || !REF.test(r))) throw new BadRequest(`${what}: write each as owner/repo#number`);
  if (v.length > 200) throw new BadRequest(`${what}: at most 200`);
  return v as string[];
};
const OWNER = /^[A-Za-z0-9-]+$/;

type RawRepo = { full_name: string; private: boolean; archived: boolean; fork: boolean; pushed_at: string; description: string | null };
const repoOf = (r: RawRepo) => ({
  name: r.full_name,
  private: r.private,
  archived: r.archived,
  fork: r.fork,
  pushedAt: r.pushed_at,
  description: r.description,
});

// /mcp for agents (Claude and others). Local only, like the API. MCP clients send no
// Origin; a browser always does, so another site's page is refused, and must send JSON.
const mcp = mcpHandler({ version: VERSION, prs: fullPrs, byRefs: (refs) => prsByRefs(refs), relink, setNeeds });
async function mcpRoute(req: Request) {
  const host = req.headers.get("host") ?? "";
  if (!(await isLocalHost(host))) return json({ error: "not a local request" }, 403);
  const origin = req.headers.get("origin");
  if (origin && origin !== `http://${host}` && origin !== `https://${host}`) return json({ error: "cross-origin request refused" }, 403);
  if (req.method === "POST" && !req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "send JSON" }, 415);
  return mcp(req);
}

// ----------------------------------------------------------------- routes --

const server = Bun.serve({
  port: PORT,
  hostname: BIND,
  // Bun closes a request after 10 idle seconds by default; a big org's repo list
  // or a first PR search can take longer.
  idleTimeout: 120,
  development: Bun.env.NODE_ENV !== "production",
  routes: {
    // The page's own paths, so a reload or a shared link opens the same view.
    "/": index,
    "/prs": index,
    "/groups": index,
    "/groups/:id": index,
    "/repos": index,

    // For `prm status`: answers without touching gh or GitHub.
    // alm's previews and servers on this machine, by repository and branch.
    "/api/running": { GET: api(async () => json(await running())) },
    "/api/health": { GET: api(async () => json({ ok: true, pid: process.pid, version: VERSION, accounts: accountSource() })) },

    "/api/accounts": {
      GET: api(async (_req, url) => json({ accounts: await accounts(url.searchParams.has("fresh")) })),
    },

    // Where repositories can come from for one account: itself, its orgs, and repos shared with it.
    "/api/owners": {
      GET: api(async (_req, url) => {
        const login = await signedIn(url.searchParams.get("account"));
        const owners = await cached(`owners:${login}`, 10 * 60_000, url.searchParams.has("fresh"), async () => {
          const [user, orgs] = await Promise.all([
            rest<{ login: string; avatar_url: string }>(login, "/user"),
            restAll<{ login: string; avatar_url: string }>(login, "/user/orgs?per_page=100"),
          ]);
          return [
            { login: user.login, kind: "user", avatar: user.avatar_url },
            ...orgs
              .map((o) => ({ login: o.login, kind: "org", avatar: o.avatar_url }))
              .sort((a, b) => a.login.localeCompare(b.login, undefined, { sensitivity: "base" })),
            { login: "", kind: "shared", avatar: null },
          ];
        });
        return json({ owners });
      }),
    },

    "/api/repos": {
      GET: api(async (_req, url) => {
        const login = await signedIn(url.searchParams.get("account"));
        const kind = url.searchParams.get("kind");
        const owner = url.searchParams.get("owner") ?? "";
        let path: string;
        if (kind === "user") path = "/user/repos?affiliation=owner&sort=pushed&per_page=100";
        else if (kind === "shared") path = "/user/repos?affiliation=collaborator&sort=pushed&per_page=100";
        else if (kind === "org" && OWNER.test(owner)) path = `/orgs/${owner}/repos?type=all&sort=pushed&per_page=100`;
        else throw new BadRequest("say which owner");
        const repos = await cached(`repos:${login}:${kind}:${owner}`, 10 * 60_000, url.searchParams.has("fresh"), async () =>
          (await restAll<RawRepo>(login, path)).map(repoOf),
        );
        return json({ repos });
      }),
    },

    // One repository by name, to check the account can read it before tracking it.
    "/api/repo": {
      GET: api(async (_req, url) => {
        const login = await signedIn(url.searchParams.get("account"));
        const name = url.searchParams.get("name")?.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/+$/, "") ?? "";
        if (!REPO.test(name)) throw new BadRequest("write it as owner/name");
        return json({ repo: repoOf(await rest<RawRepo>(login, `/repos/${name}`)) });
      }),
    },

    "/api/tracked": {
      GET: api(async () => json({ tracked: await tracked(), file: stateFile })),
      POST: api(async (req) => {
        const body = (await req.json()) as { repos?: { repo: string; account: string }[] };
        const repos = body.repos ?? [];
        if (!repos.length) throw new BadRequest("no repositories given");
        for (const r of repos) {
          if (!REPO.test(r.repo ?? "")) throw new BadRequest(`not a repository: ${r.repo}`);
          await signedIn(r.account);
        }
        forgetPrs();
        return json({ tracked: await track(repos) });
      }),
      DELETE: api(async (req) => {
        const { repo } = (await req.json()) as { repo?: string };
        if (!REPO.test(repo ?? "")) throw new BadRequest("say which repository");
        forgetPrs();
        return json({ tracked: await untrack(repo!) });
      }),
    },

    "/api/prs": {
      GET: api(async (_req, url) => {
        const state = (url.searchParams.get("state") ?? "open") as PrState;
        const who = (url.searchParams.get("who") ?? "mine") as Who;
        if (!["open", "merged", "closed"].includes(state)) throw new BadRequest("state is open, merged or closed");
        if (!["mine", "all"].includes(who)) throw new BadRequest("who is mine or all");
        const fresh = url.searchParams.has("fresh");
        const list = await tracked();
        const logins = (await accounts()).filter((a) => a.ok).map((a) => a.login);
        const result = await listPrs(state, who, fresh);
        return json({ ...result, tracked: list, me: logins });
      }),
    },

    // Pull requests by reference, in any state and any repository an account can read.
    "/api/prs/refs": {
      GET: api(async (_req, url) => {
        const refs = (url.searchParams.get("refs") ?? "").split(",").filter(Boolean);
        if (refs.length > 300) throw new BadRequest("at most 300 references");
        const bad = refs.find((r) => !REF.test(r));
        if (bad) throw new BadRequest(`not a pull request reference: ${bad}`);
        return json(await prsByRefs(refs, url.searchParams.has("fresh")));
      }),
    },

    "/api/groups": {
      GET: api(async () => json({ groups: await groups(), needs: await needs() })),
      POST: api(async (req) => {
        const body = (await req.json()) as Record<string, unknown>;
        const name = text(body.name, "name", 120);
        if (!name) throw new BadRequest("give the group a name");
        const group = await createGroup({ name, description: text(body.description, "description", 2000), prs: refList(body.prs, "prs") });
        return json({ group, groups: await groups() });
      }),
    },

    "/api/groups/:id": {
      PATCH: api(async (req) => {
        const body = (await req.json()) as Record<string, unknown>;
        const patch: GroupPatch = {
          name: text(body.name, "name", 120),
          description: text(body.description, "description", 2000),
          archived: typeof body.archived === "boolean" ? body.archived : undefined,
          add: refList(body.add, "add"),
          remove: refList(body.remove, "remove"),
          order: refList(body.order, "order"),
          sort: text(body.sort, "sort", 20),
        };
        if (patch.sort !== undefined && !GROUP_SORTS.includes(patch.sort)) throw new BadRequest(`sort is one of ${GROUP_SORTS.join(", ")}`);
        if (patch.name === "") throw new BadRequest("give the group a name");
        const group = await updateGroup(req.params?.id ?? "", patch);
        if (!group) return json({ error: "no such group" }, 404);
        return json({ group, groups: await groups() });
      }),
      DELETE: api(async (req) => {
        if (!(await deleteGroup(req.params?.id ?? ""))) return json({ error: "no such group" }, 404);
        return json({ groups: await groups() });
      }),
    },

    // What a pull request depends on, besides the one its branch is stacked on.
    "/api/needs": {
      PATCH: api(async (req) => {
        const body = (await req.json()) as Record<string, unknown>;
        const [pr] = refList([body.pr], "pr")!;
        return json({ needs: await setNeeds(pr, { add: refList(body.add, "add"), remove: refList(body.remove, "remove") }) });
      }),
    },

    "/mcp": mcpRoute,

    "/api/*": api(async () => json({ error: "no such endpoint" }, 404)),
  },
  fetch() {
    return new Response("Not found", { status: 404 });
  },
});

console.log(`pr-dashboard ${VERSION} on ${server.url} (tracked repos in ${stateFile})`);

// Warm the views the page opens with, details included, so the first visit has little to wait for.
for (const who of ["mine", "all"] as const) fullPrs("open", who).catch((e) => console.error(`warm-up: ${(e as Error).message}`));
