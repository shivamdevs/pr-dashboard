#!/usr/bin/env bun
// The dashboard's MCP server over stdio, for clients that start a command (Claude Desktop
// and others): each JSON-RPC line on stdin goes to the running dashboard's /mcp, and its
// answer comes back on stdout. The dashboard must be running; PRDASH_URL says where
// (default http://127.0.0.1:4280, or $PORT).
//
//   bun src/mcp-stdio.ts
//   docker exec -i pr-dashboard bun src/mcp-stdio.ts

const BASE = (Bun.env.PRDASH_URL ?? `http://127.0.0.1:${Bun.env.PORT ?? 4280}`).replace(/\/+$/, "");
const out = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");

async function forward(line: string) {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return out({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  try {
    const res = await fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: line,
    });
    if (res.status === 202) return;
    const text = await res.text();
    if (!res.ok && !text.startsWith("{") && !text.startsWith("[")) throw new Error(`HTTP ${res.status}`);
    process.stdout.write(text.trim() + "\n");
  } catch (e) {
    if (msg?.id === undefined) return;
    out({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32000, message: `pr-dashboard isn't answering at ${BASE} (${(e as Error).message}). Start it (bun run start, prm up or docker start pr-dashboard), or set PRDASH_URL.` },
    });
  }
}

// Answers may finish out of order; each carries its request's id.
let buffer = "";
const decoder = new TextDecoder();
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  let nl: number;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) forward(line);
  }
}
