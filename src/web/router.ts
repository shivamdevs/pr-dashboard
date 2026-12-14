// Real paths for each view, so a reload or a shared link opens the same page:
//   /              overview
//   /prs?…         pull requests, with the filters in the query
//   /groups        groups
//   /groups/:id    one group
//   /repos         tracked repositories

export type Page = "overview" | "prs" | "groups" | "group" | "repos" | "missing";
export type Route = { page: Page; id: string; query: URLSearchParams };

export function current(): Route {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const query = new URLSearchParams(location.search);
  if (path === "/") return { page: "overview", id: "", query };
  if (path === "/prs") return { page: "prs", id: "", query };
  if (path === "/groups") return { page: "groups", id: "", query };
  if (path === "/repos") return { page: "repos", id: "", query };
  const g = path.match(/^\/groups\/([^/]+)$/);
  if (g) return { page: "group", id: decodeURIComponent(g[1]), query };
  return { page: "missing", id: "", query };
}

let draw = () => {};
export const onNavigate = (fn: () => void) => (draw = fn);

export function go(href: string, replace = false) {
  const before = location.pathname;
  history[replace ? "replaceState" : "pushState"](null, "", href);
  if (location.pathname !== before) scrollTo(0, 0);
  draw();
}

// Same page, new query (filters). Typing replaces the entry instead of adding one per key.
export function setQuery(query: string, replace = false) {
  const href = `${location.pathname}${query ? `?${query}` : ""}`;
  if (href === location.pathname + location.search) return;
  history[replace ? "replaceState" : "pushState"](null, "", href);
  draw();
}

export function installRouter() {
  addEventListener("popstate", () => draw());
  // Links inside the page move without a reload; others (GitHub) open as usual.
  document.addEventListener("click", (ev) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const a = (ev.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
    if (!a || a.target || a.origin !== location.origin || a.hasAttribute("download")) return;
    ev.preventDefault();
    go(a.pathname + a.search);
  });
}
