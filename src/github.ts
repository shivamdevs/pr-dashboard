// Talks to GitHub as one or more accounts. Their tokens come from, in order:
//   PRDASH_TOKENS        tokens separated by commas, spaces or new lines
//   PRDASH_TOKENS_FILE   a file with one token per line (a Docker or Kubernetes secret)
//   gh                   every account `gh auth status` lists, through `gh auth token`
//   GH_TOKEN / GITHUB_TOKEN, when gh isn't installed
// With tokens, the first one is the default account. Tokens stay in this process,
// and never reach the browser or a log.
import { $ } from "bun";

const GH = Bun.which("gh");
const HOST = "github.com";
const API = "https://api.github.com";

export type Account = { login: string; active: boolean; scopes: string; ok: boolean };
export type Source = "tokens" | "gh";

async function givenTokens(): Promise<string[]> {
  let text = Bun.env.PRDASH_TOKENS ?? "";
  if (Bun.env.PRDASH_TOKENS_FILE) {
    // A missing file is skipped: the Docker image names one whether or not it's mounted.
    text += "\n" + (await Bun.file(Bun.env.PRDASH_TOKENS_FILE).text().catch(() => ""));
  }
  if (!text.trim() && !GH) text = Bun.env.GH_TOKEN ?? Bun.env.GITHUB_TOKEN ?? "";
  return [...new Set(text.split(/[\s,]+/).filter((t) => t && !t.startsWith("#")))];
}

export async function tokenSource(): Promise<Source> {
  return (await givenTokens()).length ? "tokens" : "gh";
}

// Accounts from given tokens: each token says whose it is (GET /user).
async function tokenAccounts(list: string[]): Promise<Account[]> {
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

export class GitHubError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

export async function listAccounts(): Promise<Account[]> {
  const given = await givenTokens();
  if (given.length) return tokenAccounts(given);
  if (!GH) {
    const file = Bun.env.PRDASH_TOKENS_FILE ? ` or put them in ${Bun.env.PRDASH_TOKENS_FILE}` : "";
    throw new GitHubError(`No GitHub accounts: set PRDASH_TOKENS${file}, or install gh and run gh auth login (see the README)`, 500);
  }
  // `gh auth status` exits 1 when any account has a problem, but still prints the JSON.
  const out = await $`${GH} auth status --hostname ${HOST} --json hosts`.quiet().nothrow();
  const text = out.stdout.toString().trim();
  if (!text) throw new GitHubError(`gh auth status printed nothing: ${out.stderr.toString().trim()}`);
  const hosts = JSON.parse(text).hosts?.[HOST] ?? [];
  return hosts.map((h: any) => ({
    login: h.login,
    active: !!h.active,
    scopes: h.scopes ?? "",
    ok: h.state === "success",
  }));
}

const tokens = new Map<string, string>();

async function token(login: string): Promise<string> {
  const known = tokens.get(login);
  if (known) return known;
  if (!GH || (await givenTokens()).length) {
    // Given tokens: learn their logins again (a token may have been replaced).
    await tokenAccounts(await givenTokens());
    const found = tokens.get(login);
    if (found) return found;
    throw new GitHubError(`No token for ${login}: add one to PRDASH_TOKENS`, 401);
  }
  const out = await $`${GH} auth token --hostname ${HOST} --user ${login}`.quiet().nothrow();
  const value = out.stdout.toString().trim();
  if (out.exitCode !== 0 || !value) throw new GitHubError(`gh has no token for ${login}; run: gh auth login`, 401);
  tokens.set(login, value);
  return value;
}

async function request(login: string, url: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const res = await fetch(url.startsWith("http") ? url : API + url, {
    ...init,
    headers: {
      Authorization: `Bearer ${await token(login)}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pr-dashboard",
      ...init.headers,
    },
  });
  // A token that has since been refreshed or replaced: read it again once.
  if (res.status === 401 && !retried) {
    tokens.delete(login);
    return request(login, url, init, true);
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

export async function graphql<T>(login: string, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await request(login, "/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw await failure(res, "GraphQL");
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length && !body.data) throw new GitHubError(body.errors.map((e) => e.message).join("; "));
  return body.data as T;
}
