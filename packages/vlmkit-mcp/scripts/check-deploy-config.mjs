import { parseWorkerOrigins } from "../src/worker-origins.ts";

try {
  parseWorkerOrigins(process.env.VLMKIT_ALLOWED_ORIGINS ?? process.env.VLMKIT_ALLOWED_ORIGIN);
  process.loadEnvFile(".env.worker");
  if (!process.env.VLMKIT_MCP_TOKEN?.trim()) throw new Error("Set VLMKIT_MCP_TOKEN in .env.worker");
  if (process.env.VLMKIT_KITESURF_TRANSPORT === "websocket" && !process.env.VLMKIT_BROWSER_RUN_TOKEN?.trim()) {
    throw new Error("Set VLMKIT_BROWSER_RUN_TOKEN in .env.worker for Kitesurf WebSocket");
  }
} catch (error) {
  if (error.code === "ENOENT") console.error("Create .env.worker with a VLMKIT_MCP_TOKEN value");
  else console.error(error.message);
  process.exitCode = 1;
}
