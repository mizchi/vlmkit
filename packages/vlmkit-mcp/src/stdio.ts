#!/usr/bin/env node
/**
 * stdio entry point for the vlmkit MCP server.
 * Run via `vlmkit mcp` (CLI subcommand) or directly with
 * `node --experimental-strip-types packages/vlmkit-mcp/src/stdio.ts`.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { isCliEntry } from "@mizchi/vlmkit-core/plugin/cli-entry.ts";

export async function runStdioServer(options: { kitesurf?: boolean } = {}): Promise<void> {
  const server = options.kitesurf
    ? await (await import("./kitesurf-stdio.ts")).createKitesurfStdioServer()
    : (await import("./server.ts")).createVlmkitMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (isCliEntry(import.meta.url, "mcp-stdio")) {
  runStdioServer({ kitesurf: process.argv.includes("--kitesurf") }).catch((err) => {
    process.stderr.write(`vlmkit mcp failed: ${String(err)}\n`);
    process.exit(1);
  });
}
