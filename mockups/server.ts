// Serves the overhaul mockups. Reads the running dashboard's API and only ever sends GET,
// so nothing done in a mockup reaches GitHub or the saved groups.
import index from "./index.html";

const API = Bun.env.PRDASH_API ?? "http://127.0.0.1:4280";
const allowed = ["/api/prs", "/api/prs/refs", "/api/groups", "/api/accounts"];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(Bun.env.PORT ?? 4290),
  idleTimeout: 60,
  routes: {
    "/api/*": async (req) => {
      const u = new URL(req.url);
      const host = u.hostname;
      if (host !== "localhost" && host !== "127.0.0.1" && !host.endsWith(".localhost")) return new Response("not here", { status: 403 });
      if (req.method !== "GET" || !allowed.includes(u.pathname)) return Response.json({ error: "the mockup only reads" }, { status: 405 });
      try {
        const r = await fetch(API + u.pathname + u.search);
        return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
      } catch {
        return Response.json({ error: "The dashboard isn't running. Start it with: prm up" }, { status: 502 });
      }
    },
    "/*": index,
  },
});
console.log(`mockups on ${server.url}`);
