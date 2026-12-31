// Serves the overhaul mockups. Reads the running dashboard's API and only ever sends GET,
// so nothing done in a mockup reaches GitHub or the saved groups.
import index from "./index.html";
import v1 from "./v1/index.html";

const API = Bun.env.PRDASH_API ?? "http://127.0.0.1:4280";
const allowed = ["/api/prs", "/api/prs/refs", "/api/groups", "/api/accounts"];
const local = (req: Request) => { const h = new URL(req.url).hostname; return h === "localhost" || h === "127.0.0.1" || h.endsWith(".localhost"); };

// What runs on this Mac for a branch: alm's previews and servers, matched by their
// folder's git remote and branch.
type Running = { repo: string; branch: string; kind: "preview" | "server"; name: string; state: string; url: string; behind: number };
let seen: { at: number; list: Promise<Running[]> } = { at: 0, list: Promise.resolve([]) };
async function running(): Promise<Running[]> {
  if (!Bun.which("alm")) return [];
  const json = async (cmd: string[]) => { try { return JSON.parse(await Bun.$`${cmd}`.quiet().nothrow().text()); } catch { return []; } };
  const [pv, serve] = await Promise.all([json(["alm", "pv", "ls", "-a", "--json", "--no-memory"]), json(["alm", "serve", "ls", "-a", "--json"])]);
  const all = [...(Array.isArray(pv) ? pv : []).map((x: any) => ({ kind: "preview" as const, name: x.id, state: x.state, url: x.url, dir: x.dir })),
    ...(Array.isArray(serve) ? serve : []).map((x: any) => ({ kind: "server" as const, name: x.name, state: x.status, url: x.url, dir: x.dir }))];
  const git = new Map<string, Promise<[string, string, number]>>();
  const where = (dir: string) => {
    if (!git.has(dir)) git.set(dir, (async () => {
      const [remote, branch] = await Promise.all([Bun.$`git -C ${dir} remote get-url origin`.quiet().nothrow().text(), Bun.$`git -C ${dir} rev-parse --abbrev-ref HEAD`.quiet().nothrow().text()]);
      let at = branch.trim(), behind = 0;
      // A preview's worktree is often detached: take the nearest remote branch that has its commit.
      if (at === "HEAD") {
        const has = (await Bun.$`git -C ${dir} for-each-ref --contains HEAD --count=8 --format=${"%(refname:lstrip=3)"} refs/remotes/origin`.quiet().nothrow().text()).split("\n").filter((x) => x && x !== "HEAD");
        const near = await Promise.all(has.map(async (b) => [Number(await Bun.$`git -C ${dir} rev-list --count HEAD..origin/${b}`.quiet().nothrow().text()), b] as const));
        [behind, at] = near.sort((x, y) => x[0] - y[0])[0] ?? [0, ""];
      }
      return [remote.trim().match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1] ?? "", at, behind] as [string, string, number];
    })());
    return git.get(dir)!;
  };
  return Promise.all(all.filter((x) => x.dir).map(async ({ dir, ...x }) => { const [repo, branch, behind] = await where(String(dir).replace(/^~/, Bun.env.HOME ?? "~")); return { ...x, repo, branch, behind }; }));
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(Bun.env.PORT ?? 4290),
  idleTimeout: 90,
  routes: {
    "/api/running": (req) => {
      if (!local(req)) return new Response("not here", { status: 403 });
      if (Date.now() - seen.at > 30_000) seen = { at: Date.now(), list: running() };
      return seen.list.then((r) => Response.json(r));
    },
    "/api/*": async (req) => {
      const u = new URL(req.url);
      if (!local(req)) return new Response("not here", { status: 403 });
      if (req.method !== "GET" || !allowed.includes(u.pathname)) return Response.json({ error: "the mockup only reads" }, { status: 405 });
      try {
        const r = await fetch(API + u.pathname + u.search);
        return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
      } catch {
        return Response.json({ error: "The dashboard isn't running. Start it with: prm up" }, { status: 502 });
      }
    },
    // The first round's three options.
    "/a": v1, "/a/*": v1, "/b": v1, "/b/*": v1, "/c": v1, "/c/*": v1,
    "/*": index,
  },
});
console.log(`mockups on ${server.url}`);
