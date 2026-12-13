// Talks to GitHub as the accounts `gh` is signed in to. Tokens come from
// `gh auth token`, stay in this process, and never reach the browser or a log.
import { $ } from "bun";

const GH = Bun.which("gh") ?? "/opt/homebrew/bin/gh";
const HOST = "github.com";
const API = "https://api.github.com";

export type Account = { login: string; active: boolean; scopes: string; ok: boolean };

export class GitHubError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

export async function listAccounts(): Promise<Account[]> {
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
  // A token gh has since refreshed: read it again once.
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
