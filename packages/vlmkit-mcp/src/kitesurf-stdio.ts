import { readFile } from "node:fs/promises";
import { VLMKIT_VERSION } from "@mizchi/vlmkit-core/version.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { KITESURF_COMPATIBLE_TOOLS } from "./kitesurf-compat.ts";
import {
  KITESURF_ADDITIONAL_TOOLS,
  KITESURF_INSPECTION_TOOLS,
  KITESURF_STATIC_TOOLS,
  KITESURF_WIDTH_TOOLS,
} from "./kitesurf-static-tools.ts";

export async function createKitesurfStdioServer(env = process.env): Promise<Server> {
  const endpoint = env.VLMKIT_KITESURF_MCP_URL;
  const token = env.VLMKIT_MCP_TOKEN;
  if (!endpoint || !token) throw new Error("--kitesurf requires VLMKIT_KITESURF_MCP_URL and VLMKIT_MCP_TOKEN");
  const url = new URL(endpoint);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== "https:" && !local)) {
    throw new Error("VLMKIT_KITESURF_MCP_URL must be an HTTPS URL or a loopback HTTP URL without credentials");
  }
  const identity = { name: "vlmkit", version: VLMKIT_VERSION };
  const remote = new Client(identity);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  try {
    await remote.connect(transport);
    const { tools } = await remote.listTools();
    const profile = new Set<string>([
      ...KITESURF_COMPATIBLE_TOOLS,
      "verify_flow",
      "check_a11y_focus",
      "check_scroll",
      ...KITESURF_STATIC_TOOLS,
      ...KITESURF_WIDTH_TOOLS,
      ...KITESURF_ADDITIONAL_TOOLS,
      ...KITESURF_INSPECTION_TOOLS,
      "check_accessible_names",
    ]);
    const compatible = tools.filter(({ name }) => profile.has(name));
    const allowed = new Set(compatible.map(({ name }) => name));
    if (KITESURF_COMPATIBLE_TOOLS.some((name) => !allowed.has(name))) {
      throw new Error("Kitesurf endpoint is missing check_layout or check_copy");
    }

    const server = new Server(identity, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: compatible.map((tool) =>
        tool.name === "check_copy"
          ? {
              ...tool,
              description: `${tool.description} Pass manifest and forbid as local file paths.`,
              inputSchema: {
                ...tool.inputSchema,
                properties: {
                  ...tool.inputSchema.properties,
                  manifest: { type: "string", description: "Local path to the copy manifest." },
                  forbid: { type: "string", description: "Local path to the forbidden copy list." },
                },
              },
            }
          : tool,
      ),
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
      if (!allowed.has(params.name))
        throw new McpError(ErrorCode.InvalidParams, `Unavailable in --kitesurf mode: ${params.name}`);
      const args = { ...params.arguments };
      if (params.name === "check_copy") {
        const fields = ["manifest", "forbid"] as const;
        await Promise.all(
          fields.map(async (field) => {
            const path = args[field];
            if (typeof path === "string") args[field] = await readFile(path, "utf8");
          }),
        );
      }
      return remote.callTool({ ...params, arguments: args }, CallToolResultSchema, { signal });
    });
    server.onclose = () => {
      void remote.close();
    };
    return server;
  } catch (error) {
    await remote.close();
    throw error;
  }
}
