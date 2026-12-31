// What runs on this Mac for a branch: alm's previews and servers, matched to a repository
// and branch by their folder's git remote and HEAD. Without alm (in Docker, say) it's empty.
export type Running = { repo: string; branch: string; kind: "preview" | "server"; name: string; state: string; url: string; behind: number };

let seen: { at: number; list: Promise<Running[]> } = { at: 0, list: Promise.resolve([]) };

// Asked often (each page load); worked out at most every 30 seconds.
export function running(): Promise<Running[]> {
  if (Date.now() - seen.at > 30_000) seen = { at: Date.now(), list: look().catch(() => []) };
  return seen.list;
}

const text = (cmd: string[]) => Bun.$`${cmd}`.quiet().nothrow().text();
async function json(cmd: string[]): Promise<any[]> {
  try {
    const v = JSON.parse(await text(cmd));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

async function look(): Promise<Running[]> {
  if (!Bun.which("alm")) return [];
  const [pv, serve] = await Promise.all([json(["alm", "pv", "ls", "-a", "--json", "--no-memory"]), json(["alm", "serve", "ls", "-a", "--json"])]);
  const all = [
    ...pv.map((x) => ({ kind: "preview" as const, name: String(x.id ?? ""), state: String(x.state ?? ""), url: String(x.url ?? ""), dir: x.dir })),
    ...serve.map((x) => ({ kind: "server" as const, name: String(x.name ?? ""), state: String(x.status ?? ""), url: String(x.url ?? ""), dir: x.dir })),
  ];
  const git = new Map<string, Promise<[string, string, number]>>();
  const where = (dir: string) => {
    if (!git.has(dir)) git.set(dir, branchOf(dir));
    return git.get(dir)!;
  };
  return Promise.all(
    all
      .filter((x) => x.dir)
      .map(async ({ dir, ...x }) => {
        const [repo, branch, behind] = await where(String(dir).replace(/^~/, Bun.env.HOME ?? "~"));
        return { ...x, repo, branch, behind };
      }),
  );
}

async function branchOf(dir: string): Promise<[string, string, number]> {
  const [remote, head] = await Promise.all([text(["git", "-C", dir, "remote", "get-url", "origin"]), text(["git", "-C", dir, "rev-parse", "--abbrev-ref", "HEAD"])]);
  let branch = head.trim();
  let behind = 0;
  // A preview's worktree is often detached: take the nearest remote branch that has its commit.
  if (branch === "HEAD") {
    const has = (await text(["git", "-C", dir, "for-each-ref", "--contains", "HEAD", "--count=8", "--format=%(refname:lstrip=3)", "refs/remotes/origin"]))
      .split("\n")
      .filter((x) => x && x !== "HEAD");
    const near = await Promise.all(has.map(async (b) => [Number(await text(["git", "-C", dir, "rev-list", "--count", `HEAD..origin/${b}`])), b] as const));
    [behind, branch] = near.sort((x, y) => x[0] - y[0])[0] ?? [0, ""];
  }
  return [remote.trim().match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1] ?? "", branch, behind];
}
