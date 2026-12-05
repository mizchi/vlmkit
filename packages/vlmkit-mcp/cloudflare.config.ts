import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };
import { parseWorkerOrigins } from "./src/worker-origins.ts";

const originSetting = process.env.VLMKIT_ALLOWED_ORIGINS ?? process.env.VLMKIT_ALLOWED_ORIGIN;
const allowedOrigins = originSetting === undefined ? "" : [...parseWorkerOrigins(originSetting)].join(",");
const resourceOrigins = parseWorkerOrigins(
  process.env.VLMKIT_ALLOWED_RESOURCE_ORIGINS ?? "https://fonts.googleapis.com,https://fonts.gstatic.com",
  "VLMKIT_ALLOWED_RESOURCE_ORIGINS",
);
const flowTransport = process.env.VLMKIT_KITESURF_TRANSPORT ?? "script";
if (flowTransport !== "script" && flowTransport !== "websocket") {
  throw new Error("VLMKIT_KITESURF_TRANSPORT must be script or websocket");
}
const accountId = process.env.VLMKIT_BROWSER_RUN_ACCOUNT_ID ?? "";
if (flowTransport === "websocket" && !/^[\da-f]{32}$/i.test(accountId)) {
  throw new Error("VLMKIT_BROWSER_RUN_ACCOUNT_ID is required for Kitesurf WebSocket");
}

export default defineConfig({
  worker: {
    name: "vlmkit",
    entrypoint,
    compatibilityDate: "2026-12-04",
    compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    env: {
      BROWSER: bindings.browser(),
      VLMKIT_MCP_TOKEN: bindings.secret(),
      VLMKIT_ALLOWED_ORIGINS: bindings.text(allowedOrigins),
      VLMKIT_ALLOWED_RESOURCE_ORIGINS: bindings.text([...resourceOrigins].join(",")),
      VLMKIT_KITESURF_TRANSPORT: bindings.text(flowTransport),
      ...(flowTransport === "websocket" && {
        VLMKIT_BROWSER_RUN_ACCOUNT_ID: bindings.text(accountId),
        VLMKIT_BROWSER_RUN_TOKEN: bindings.secret(),
      }),
    },
  },
});
