// Talks to GitHub as one or more accounts, from the first of these that has any:
//   PRDASH_TOKENS          tokens separated by commas, spaces or new lines
//   PRDASH_TOKENS_FILE     a file with one token per line (a Docker or Kubernetes secret)
//   gh                     every account `gh auth status` lists, through `gh auth token`
//   GH_TOKEN, GITHUB_TOKEN
//   git                    the github.com login git's credential helper has (osxkeychain,
//                          Git Credential Manager, libsecret, a store file…), never prompting
// With tokens, each one names its own account (GET /user) and the first is the default.
// Tokens stay in this process, and never reach the browser or a log.
import { $ } from "bun";

const GH = Bun.which("gh");
const GIT = Bun.which("git");
const HOST = "github.com";
const API = "https://api.github.com";

export type Account = { login: string; active: boolean; scopes: string; ok: boolean };
export type Source = "tokens" | "gh" | "env" | "git" | "none";

export class GitHubError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

const words = (text: string) => [...new Set(text.replace(/#.*$/gm, "").split(/[\s,]+/).filter(Boolean))];

async function configuredTokens(): Promise<string[]> {
  let text = Bun.env.PRDASH_TOKENS ?? "";
  // A missing file is skipped: the Docker image names one whether or not it's mounted.
  if (Bun.env.PRDASH_TOKENS_FILE) text += "\n" + (await Bun.file(Bun.env.PRDASH_TOKENS_FILE).text().catch(() => ""));
  return words(text);
}

// What git's credential helper holds for github.com. Nothing may prompt: no terminal,
// no askpass program, no Git Credential Manager window.
async function gitToken(): Promise<string> {
  if (!GIT) return "";
  const proc = Bun.spawn([GIT, "-c", "core.askPass=", "-c", "credential.interactive=never", "credential", "fill"], {
    stdin: new Blob([`protocol=https\nhost=${HOST}\n\n`]),
    stdout: "pipe",
    stderr: "ignore",
    env: { ...Bun.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "", SSH_ASKPASS: "" },
  });
  const timer = setTimeout(() => proc.kill(), 5000);
  const out = await new Response(proc.stdout).text();
  clearTimeout(timer);
  if ((await proc.exited) !== 0) return "";
  return out.match(/^password=(.+)$/m)?.[1]?.trim() ?? "";
}

let source: Source = "none";
// Where the accounts came from, as of the last listAccounts().
export const accountSource = () => source;

const tokens = new Map<string, string>();

// Accounts from tokens: each token says whose it is.
async function tokenAccounts(list: string[], from: Source): Promise<Account[]> {
  source = from;
  return Promise.all(
    list.map(async (value, i) => {
      const res = await fetch(API + "/user", {
        headers: { Authorization: `Bearer ${value}`, Accept: "application/vnd.github+json", "User-Agent": "pr-dashboard" },
      }).catch(() => null);
      const user = res?.ok ? ((await res.json()) as { login: string }) : null;
      const login = user?.login ?? `token ${i + 1}`;
      if (user) tokens.set(login, value);
      return { login, active: i === 0, scopes: res?.headers.get("x-oauth-scopes") ?? "", ok: !!user };
    }),
  );
}

async function ghAccounts(): Promise<Account[]> {
  if (!GH) return [];
  // `gh auth status` exits 1 when any account has a problem, but still prints the JSON.
  const out = await $`${GH} auth status --hostname ${HOST} --json hosts`.quiet().nothrow();
  const text = out.stdout.toString().trim();
  if (!text) return [];
  const hosts = JSON.parse(text).hosts?.[HOST] ?? [];
  if (hosts.length) source = "gh";
  return hosts.map((h: any) => ({
    login: h.login,
    active: !!h.active,
    scopes: h.scopes ?? "",
    ok: h.state === "success",
  }));
}

export async function listAccounts(): Promise<Account[]> {
  const configured = await configuredTokens();
  if (configured.length) return tokenAccounts(configured, "tokens");
  const gh = await ghAccounts();
  if (gh.length) return gh;
  const env = words(Bun.env.GH_TOKEN ?? Bun.env.GITHUB_TOKEN ?? "");
  if (env.length) return tokenAccounts(env, "env");
  const git = await gitToken();
  if (git) return tokenAccounts([git], "git");
  source = "none";
  const file = Bun.env.PRDASH_TOKENS_FILE ? ` (or put them in ${Bun.env.PRDASH_TOKENS_FILE})` : "";
  throw new GitHubError(
    `No GitHub accounts: sign in with gh (gh auth login) or git (a credential helper with a github.com login), or set PRDASH_TOKENS${file}. See the README.`,
    500,
  );
}

async function token(login: string): Promise<string> {
  const known = tokens.get(login);
  if (known) return known;
  if (source === "gh" && GH) {
    const out = await $`${GH} auth token --hostname ${HOST} --user ${login}`.quiet().nothrow();
    const value = out.stdout.toString().trim();
    if (out.exitCode !== 0 || !value) throw new GitHubError(`gh has no token for ${login}; run: gh auth login`, 401);
    tokens.set(login, value);
    return value;
  }
  // Tokens from elsewhere: look them up again (one may have been replaced).
  await listAccounts();
  const found = tokens.get(login);
  if (found) return found;
  throw new GitHubError(`No token for ${login} any more`, 401);
}

// At most this many calls in flight per account: GitHub's secondary rate limits punish
// bursts of concurrent requests, and lists, groups and agents can all ask at once.
const PARALLEL = 6;
// `urgent` calls (a list the page is waiting on) go ahead of queued ones (details).
const slots = new Map<string, { busy: number; queue: (() => void)[] }>();
async function slot<T>(login: string, run: () => Promise<T>, urgent = false): Promise<T> {
  const s = slots.get(login) ?? { busy: 0, queue: [] };
  slots.set(login, s);
  if (s.busy >= PARALLEL) await new Promise<void>((go) => (urgent ? s.queue.unshift(go) : s.queue.push(go)));
  s.busy++;
  try {
    return await run();
  } finally {
    s.busy--;
    s.queue.shift()?.();
  }
}

async function request(login: string, url: string, init: RequestInit = {}, retried = false, urgent = false): Promise<Response> {
  const res = await slot(login, async () => fetch(url.startsWith("http") ? url : API + url, {
    ...init,
    headers: {
      Authorization: `Bearer ${await token(login)}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pr-dashboard",
      ...init.headers,
    },
  }), urgent);
  // A token that has since been refreshed or replaced: read it again once.
  if (res.status === 401 && !retried) {
    tokens.delete(login);
    return request(login, url, init, true, urgent);
  }
  return res;
}

async function failure(res: Response, what: string): Promise<GitHubError> {
  let message = res.statusText;
  try {
    message = (await res.json()).message ?? message;
  } catch {}
  return new GitHubError(`${what}: ${message} (HTTP ${res.status})`, res.status === 404 ? 404 : 502);
}

export async function rest<T>(login: string, path: string): Promise<T> {
  const res = await request(login, path);
  if (!res.ok) throw await failure(res, `GET ${path}`);
  return res.json() as Promise<T>;
}

// Every page of a list, up to `max` items. The first page's Link header says how
// many pages there are, so the rest are fetched at once rather than one by one.
export async function restAll<T>(login: string, path: string, max = 2000): Promise<T[]> {
  const page = async (url: string) => {
    const res = await request(login, url);
    if (!res.ok) throw await failure(res, `GET ${path}`);
    return { items: (await res.json()) as T[], link: res.headers.get("link") ?? "" };
  };
  const first = await page(path);
  const last = first.link.match(/<([^>]+)>;\s*rel="last"/)?.[1];
  if (!last) return first.items.slice(0, max);
  const url = new URL(last);
  const pages = Number(url.searchParams.get("page"));
  const perPage = Math.max(first.items.length, 1);
  const wanted = Math.min(pages, Math.ceil(max / perPage));
  const rest = await Promise.all(
    Array.from({ length: wanted - 1 }, (_, i) => {
      url.searchParams.set("page", String(i + 2));
      return page(url.toString());
    }),
  );
  return [first.items, ...rest.map((r) => r.items)].flat().slice(0, max);
}

export async function graphql<T>(login: string, query: string, variables: Record<string, unknown>, urgent = false): Promise<T> {
  const res = await request(login, "/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  }, false, urgent);
  if (!res.ok) throw await failure(res, "GraphQL");
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length && !body.data) throw new GitHubError(body.errors.map((e) => e.message).join("; "));
  return body.data as T;
}
