import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [endpoint, source] = process.argv.slice(2);
const token = process.env.VLMKIT_MCP_TOKEN;
const url = endpoint ? URL.parse(endpoint) : null;
const loopback = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
if (!url || (url.protocol !== "https:" && !loopback) || url.username || url.password || !token?.trim()) {
  console.error("Set VLMKIT_MCP_TOKEN and run pnpm check:remote <https://worker.example/mcp> [page-to-check]");
  process.exit(2);
}

const client = new Client({ name: "vlmkit-remote-check", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(url, {
  requestInit: { headers: { authorization: `Bearer ${token}`, "user-agent": "vlmkit-remote-check/1.0" } },
});
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const names = new Set(tools.map(({ name }) => name));
  for (const name of ["check_static", "check_css", "capture_screenshot", "inspect_elements", "check_layout"]) {
    if (!names.has(name)) throw new Error(`Expected remote tool ${name} is missing`);
  }
  console.log(`Remote MCP discovered ${tools.length} tools`);
  if (source) {
    const { isError, content, structuredContent } = await client.callTool({
      name: "inspect_elements",
      arguments: { url: source, selectors: ["body"] },
    });
    if (isError) throw new Error(content?.find?.((item) => item.type === "text")?.text ?? "Kitesurf inspection failed");
    if (structuredContent?.browser !== "kitesurf" || structuredContent.elements?.[0]?.count !== 1) {
      throw new Error("Kitesurf did not render the page body");
    }
    console.log("Kitesurf rendered the page and returned the body element");

    const layout = await client.callTool({
      name: "check_layout",
      arguments: { source, contract: { rules: [{ selector: "body", at: 800, count: 1 }] } },
    });
    if (layout.structuredContent?.passed !== 1) {
      const detail = layout.content?.find?.((item) => item.type === "text")?.text;
      throw new Error(`Kitesurf did not measure the body in-page${detail ? `: ${detail}` : ""}`);
    }
    console.log("Kitesurf ran an in-page layout measurement");
  }
} finally {
  await client.close();
}
