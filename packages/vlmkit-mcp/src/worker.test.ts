import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { test, vi } from "vite-plus/test";
import { createKitesurfStdioServer } from "./kitesurf-stdio.ts";
import worker from "./worker.ts";

const endpoint = new URL("https://mcp.example.com/mcp");
const viewport = { width: 128, height: 128 };
const staticTools = [
  "check_integrity",
  "check_composition",
  "check_design",
  "check_color",
  "check_tokens",
  "check_a11y_contrast",
  "scan_scroll",
  "check_css",
  "check_motion",
  "check_static",
  "check_reset",
  "scan_style",
];
const widthTools = ["scan_breakpoints", "check_breakpoints", "check_responsive"];
const extraTools = [
  "check_a11y_touch",
  "check_asset",
  "check_equivalence",
  "check_a11y_tree",
  "check_drift_component",
  "check_grounding",
  "stress_i18n",
];
// Two solid 128×128 PNGs with RGB (10,20,30) and (80,40,110).
const baselinePng =
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAAyElEQVR42u3RoQEAMAjAsDGJRvP/mZwBIj2hiax+2utbAACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACcKEBJkYBPJupc+4AAAAASUVORK5CYII=";
const currentPng =
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAAyUlEQVR42u3RMQEAMAjAsDE1yEEJ/k9kwJFKaKKyn/b6FgAAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAFxoAAFoAeZZJMgEAAAAAElFTkSuQmCC";

function fixture(
  originSettings: {
    VLMKIT_ALLOWED_ORIGIN?: string;
    VLMKIT_ALLOWED_ORIGINS?: string;
    VLMKIT_ALLOWED_RESOURCE_ORIGINS?: string;
  } = {
    VLMKIT_ALLOWED_ORIGIN: "https://example.com",
  },
) {
  const quickAction = vi.fn(
    async (
      action: string,
      {
        url,
        elements,
        root,
        addScriptTag,
        viewport: size,
      }: {
        url: string;
        elements?: { selector: string }[];
        root?: string;
        addScriptTag?: { content: string }[];
        viewport: { width: number; height: number };
      },
    ) => {
      if (action === "content") {
        assert.ok(addScriptTag?.[0]);
        const script = addScriptTag[0].content;
        const isCopy = script.includes("visibility:");
        const emptyProbes = ["blocks", "clip", "collapse", "protrusions", "alignment", "occlusions"];
        const measurements = Object.fromEntries(emptyProbes.map((name) => [name, { ok: true, data: [] }]));
        const data = script.includes("function inflateAll")
          ? (() => {
              const before = {
                path: "div.label",
                tag: "div",
                text: "Go",
                width: 32,
                height: 20,
                right: 32,
                parentRight: 128,
                clientWidth: 32,
                scrollWidth: 32,
              };
              return { before: [before], after: [{ ...before, text: "GoXXXX", scrollWidth: 48 }] };
            })()
          : script.includes("function collectComponents")
            ? {
                matched: 2,
                instances: [
                  {
                    index: 0,
                    classList: "div.card",
                    bbox: { x: 0, y: 0, width: 50, height: 50 },
                    style: { color: "red" },
                  },
                  {
                    index: 1,
                    classList: "div.card.featured",
                    bbox: { x: 0, y: 0, width: 50, height: 50 },
                    style: { color: "blue" },
                  },
                ],
              }
            : script.includes("function a11yTouch")
              ? [{ path: "button#tiny", tag: "button", text: "Tiny", bbox: { x: 4, y: 4, width: 12, height: 12 } }]
              : script.includes("gridColumnCount")
                ? {
                    horizontalOverflow: 0,
                    elements: [
                      {
                        selector: "#card",
                        hidden: size.width === 768,
                        display: "block",
                        position: "static",
                        float: "none",
                        flexDirection: "row",
                        flexWrap: "nowrap",
                        gridColumnCount: 0,
                        order: "0",
                        textAlign: "start",
                      },
                    ],
                  }
                : script.includes("composition: collect(") && !script.includes("scroll: collect(")
                  ? Object.fromEntries(["design", "composition", "color"].map((key) => [key, { ok: true, data: {} }]))
                  : script.includes("Too many stylesheets for Veriss")
                    ? {
                        styles: {
                          ok: true,
                          data: {
                            html: "<!doctype html><html><body><main><p>CSS fixture</p></main></body></html>",
                            images: {},
                            sheets: [
                              {
                                sheet: "style[1]",
                                text: url.endsWith("/boundary")
                                  ? "@media (width: 768px) { #card { display: none; } }"
                                  : "p { color: #12345; width: 100; }",
                              },
                              ...(url.endsWith("/linked")
                                ? [{ href: "https://example.com/layout.css", media: "(min-width: 500px)" }]
                                : url.endsWith("/foreign")
                                  ? [{ href: "https://cdn.example.org/layout.css" }]
                                  : []),
                            ],
                            ...(url.endsWith("/missing-sheet")
                              ? { omitted: ["https://cdn.example.org/layout.css"] }
                              : { omitted: [] }),
                          },
                        },
                        motion: { ok: true, data: { cssText: "@keyframes pulse {}", unreadable: [], samples: [] } },
                      }
                    : script.includes("scroll: collect(") || script.includes("contrast: collect(")
                      ? {
                          ...measurements,
                          contrast: { ok: true, data: { samples: [] } },
                          resources: { ok: true, data: { brokenImages: [], brokenFonts: [] } },
                          scroll: {
                            ok: true,
                            data: {
                              elements: [],
                              page: {
                                viewportWidth: size.width,
                                viewportHeight: size.height,
                                scrollWidth: 960,
                                scrollHeight: size.height,
                                overflowOffenders: [],
                              },
                            },
                          },
                          design: { ok: false, error: "test probe unavailable" },
                          starved: { ok: true, data: [] },
                        }
                      : isCopy
                        ? {
                            text: "Ready TODO hidden",
                            visibility: { visible: "Ready TODO", invisible: [{ text: "hidden", reason: "hidden" }] },
                          }
                        : { rects: { h1: [{ left: 0, top: 0, width: 128, height: 25 }], "#hidden": [] }, invalid: [] };
        const measurement = "styles" in data && !script.includes("styles: collect(") ? data.styles?.data : data;
        const id = /node\.id = "(vlmkit-[a-f0-9-]+)";/.exec(script)?.[1];
        assert.ok(id);
        const json = JSON.stringify({ url, data: measurement }).replaceAll("<", "\\u003c");
        const html = `<!doctype html><html><body><script id="${id}" type="application/json">${json}</script></body></html>`;
        return Response.json({ success: true, result: html, meta: { status: 200 } });
      }
      if (action === "accessibilityTree") {
        const children = [{ role: "button", name: "Save" }];
        if (!url.endsWith("/accessible")) children.push({ role: "button", name: "" });
        const tree =
          root === "#absent"
            ? null
            : {
                role: "RootWebArea",
                children: [...children, { role: "image", ...(url.endsWith("/accessible") ? { name: "Banner" } : {}) }],
              };
        return Response.json({
          success: true,
          result: { accessibilityTree: tree },
          meta: { status: url.endsWith("/gone") ? 404 : 200 },
        });
      }
      if (action === "scrape") {
        const result = elements!
          .filter(({ selector }) => selector !== ".omitted")
          .map(({ selector }) => ({
            selector,
            results:
              selector === "body"
                ? [{ left: 0, top: 0, width: 128, height: 110, text: "New\n copy. Old price. TODO." }]
                : selector === "h1"
                  ? [{ left: 0, top: 0, width: 128, height: 25, text: "Kitesurf", html: "Kitesurf", attributes: [] }]
                  : [
                      { left: 0, top: 40, width: 64, height: 32, text: "Buy", html: "Buy", attributes: [] },
                      { left: 64, top: 40, width: 64, height: 32, text: "Sell", html: "Sell", attributes: [] },
                      { left: 0, top: 0, width: 0, height: 0, text: "Hidden", html: "Hidden", attributes: [] },
                    ],
          }));
        return Response.json({ success: true, result });
      }
      const png = url.endsWith("/baseline") ? baselinePng : currentPng;
      return new Response(Uint8Array.from(Buffer.from(png, "base64")), { headers: { "content-type": "image/png" } });
    },
  );
  const env = {
    BROWSER: {
      quickAction,
      async script() {
        throw new Error("Unexpected Browser Run script");
      },
    },
    VLMKIT_MCP_TOKEN: "test-token",
    ...originSettings,
  };
  const client = new Client({ name: "worker-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => worker.fetch(new Request(input, init), env),
    requestInit: { headers: { authorization: "Bearer test-token" } },
  });
  return { client, transport, env, quickAction };
}

test("remote MCP serves Kitesurf captures and the shared RGB change measurement", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    assert.deepEqual(
      (await client.listTools()).tools.map(({ name }) => name),
      [
        "capture_screenshot",
        "compare_screenshots",
        "inspect_elements",
        "check_box_layout",
        "check_element_copy",
        "check_accessible_names",
        "check_layout",
        "check_copy",
        "verify_flow",
        "check_a11y_focus",
        "check_scroll",
        ...staticTools,
        ...widthTools,
        ...extraTools,
      ],
    );
    const capture = await client.callTool({
      name: "capture_screenshot",
      arguments: { url: "https://example.com/baseline", viewport },
    });
    assert.deepEqual(capture.content, [{ type: "image", mimeType: "image/png", data: baselinePng }]);
    assert.deepEqual(quickAction.mock.calls[0], [
      "screenshot",
      {
        browser: "kitesurf",
        url: "https://example.com/baseline",
        viewport,
        screenshotOptions: { type: "png" },
        allowRequestPattern: ["^https://example\\.com/"],
        gotoOptions: { waitUntil: "load", timeout: 15_000 },
      },
    ]);
    const diff = await client.callTool({
      name: "compare_screenshots",
      arguments: { baseline: "https://example.com/baseline", current: "https://example.com/current", viewport },
    });
    assert.deepEqual(diff.structuredContent, {
      browser: "kitesurf",
      width: 128,
      height: 128,
      changedPixels: 16_384,
      totalPixels: 16_384,
      changedFraction: 1,
      maxChannelDelta: 80,
      meanChannelDelta: 80,
    });
  } finally {
    await client.close();
  }
});

test("Kitesurf compatibility tools keep the layout contract and copy report shapes", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const source = "https://example.com/";
    const rules = [
      { selector: "h1", at: 1280, minWidth: 120 },
      { selector: "#hidden", at: 375, visible: false, count: 0 },
    ];
    const layout = await client.callTool({ name: "check_layout", arguments: { source, contract: { rules } } });
    assert.equal(layout.isError, false);
    assert.match(JSON.stringify(layout.content), /check_layout: SATISFIED \(2\/2 rules\)/);
    assert.match(JSON.stringify(layout.structuredContent), /"viewport":375/);
    const copy = await client.callTool({
      name: "check_copy",
      arguments: { source, manifest: "# Main\n- Ready\n- hidden", forbid: "TODO", waitUntil: "domcontentloaded" },
    });
    assert.equal(copy.isError, true);
    const report = copy.structuredContent as { invisibleLines: unknown[]; placeholders: unknown[] };
    assert.deepEqual(report.invisibleLines, [{ line: "hidden", reason: "hidden" }]);
    assert.deepEqual(report.placeholders, ["TODO"]);
    assert.equal(quickAction.mock.calls.length, 3);
    const unsupported = await client.callTool({ name: "check_copy", arguments: { source, target: "old.png" } });
    assert.equal(unsupported.isError, true);
    assert.match(JSON.stringify(unsupported.content), /target/);
    assert.equal(quickAction.mock.calls.length, 3);
  } finally {
    await client.close();
  }
});

test("Kitesurf copy preserves measurement text in rendered HTML and reports missing evidence", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const source = "https://example.com/";
    const copy = "日本語 < & > </script>";
    quickAction.mockImplementationOnce(async (action, { addScriptTag, url }) => {
      assert.equal(action, "content");
      const node = { id: "", type: "", textContent: "" };
      runInNewContext(addScriptTag![0]!.content, {
        location: { href: url },
        document: {
          createElement: () => node,
          body: { innerText: copy, querySelectorAll: () => [], appendChild: () => undefined },
          createTreeWalker: () => ({ nextNode: () => null }),
        },
        NodeFilter: { SHOW_TEXT: 4 },
      });
      assert.ok(!node.textContent.includes("<"));
      return new Response(`<script id="${node.id}" type="${node.type}">${node.textContent}</script>`, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });
    const measured = await client.callTool({ name: "check_copy", arguments: { source, forbid: copy } });
    const report = measured.structuredContent as { forbiddenLines: unknown } | undefined;
    assert.deepEqual(report?.forbiddenLines, [{ line: copy, where: "invisible" }]);

    quickAction.mockResolvedValueOnce(
      Response.json({ success: true, result: "<!doctype html><p>Page text without a measurement</p>" }),
    );
    const missing = await client.callTool({ name: "check_copy", arguments: { source } });
    assert.equal(missing.isError, true);
    assert.match(JSON.stringify(missing.content), /did not return the in-page measurement/);

    quickAction.mockResolvedValueOnce(
      Response.json({ success: true, result: "<!doctype html><p>Not found</p>", meta: { status: 404 } }),
    );
    const gone = await client.callTool({ name: "check_copy", arguments: { source } });
    assert.equal(gone.isError, true);
    assert.match(JSON.stringify(gone.content), /could not load the page \(HTTP 404\)/);
  } finally {
    await client.close();
  }
});

test("remote verify_flow uses the shared flow contract and stops at the first unmet assertion", async () => {
  const { env } = fixture();
  const intercepted: string[] = [];
  let mouseReleases = 0;
  const script = vi.fn(async (code: string, _options: { browser: string; timeout: number }) => {
    type Paused = { requestId: string; request: { url: string }; resourceType: string };
    let onRequest: ((event: Paused) => void) | undefined;
    const result = await runInNewContext(code, { URL, setTimeout })({
      on(_event: string, callback: (event: Paused) => void) {
        onRequest = callback;
      },
      async send(method: string, params: Record<string, unknown>) {
        switch (method) {
          case "Page.navigate":
            onRequest?.({ requestId: "page", request: { url: String(params.url) }, resourceType: "Document" });
            onRequest?.({
              requestId: "asset",
              request: { url: "https://cdn.example.org/file.js" },
              resourceType: "Script",
            });
            return {};
          case "Fetch.continueRequest":
          case "Fetch.failRequest":
            intercepted.push(`${method} ${params.requestId}`);
            return {};
          case "Input.dispatchMouseEvent":
            if (params.type === "mouseReleased") mouseReleases++;
            return {};
          case "Runtime.evaluate": {
            const expression = String(params.expression);
            const value = expression.startsWith("location.origin")
              ? "https://example.com/"
              : expression.includes("scrollIntoView")
                ? { x: 5, y: 10 }
                : {
                    focused: "#menu",
                    assertions: [
                      {
                        assert: { assert: "attr", selector: "#menu", name: "aria-expanded", equals: "true" },
                        passed: false,
                        actual: "false",
                      },
                    ],
                  };
            return { result: { value } };
          }
          default:
            return {};
        }
      },
    });
    return Response.json({ success: true, result });
  });
  const client = new Client({ name: "flow-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => worker.fetch(new Request(input, init), { ...env, BROWSER: { ...env.BROWSER, script } }),
    requestInit: { headers: { authorization: "Bearer test-token" } },
  });
  await client.connect(transport);
  try {
    const source = "https://example.com/";
    const flow = {
      steps: [
        {
          do: { action: "click", selector: "#menu" },
          expect: [{ assert: "attr", selector: "#menu", name: "aria-expanded", equals: "true" }],
        },
        { do: { action: "wait", ms: 10 } },
      ],
    };
    const result = await client.callTool({ name: "verify_flow", arguments: { source, flow } });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.structuredContent), /"passed":0,"total":2,"done":false/);
    assert.equal(script.mock.calls.length, 1);
    assert.equal(script.mock.calls[0]![1].browser, "kitesurf");
    assert.equal(mouseReleases, 1);
    assert.deepEqual(intercepted, ["Fetch.continueRequest page", "Fetch.failRequest asset"]);
    const failedReport = result.structuredContent as { steps: { assertions: { actual: string }[] }[] };
    assert.equal(failedReport.steps[0]?.assertions[0]?.actual, "false");
    assert.equal(failedReport.steps.length, 1);

    const unsupported = await client.callTool({
      name: "verify_flow",
      arguments: { source, flow: { steps: [{ do: { action: "press", key: "UndefinedKey" } }] } },
    });
    assert.equal(unsupported.isError, true);
    assert.match(JSON.stringify(unsupported.content), /does not support the key/);
    assert.equal(script.mock.calls.length, 1);
  } finally {
    await client.close();
  }
});

test("direct Kitesurf tools preserve page state, diagnostic events, and evidence images", async () => {
  const { env } = fixture();
  const source = "https://example.com/";
  const browserId = "a".repeat(32);
  const sockets: LocalSocket[] = [];
  let abortCapture = false;
  class LocalSocket extends EventTarget {
    readyState: number = WebSocket.OPEN;
    calls: string[] = [];
    widths: number[] = [];
    value = "old";
    top = 0;
    dark = false;
    expanded = false;
    accept() {}
    close(code: number) {
      this.readyState = WebSocket.CLOSED;
      this.dispatchEvent(Object.assign(new Event("close"), { code }));
    }
    emit(data: unknown) {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
    }
    send(raw: string) {
      const { id, method, params, sessionId } = JSON.parse(raw);
      this.calls.push(method);
      let result: unknown = {};
      switch (method) {
        case "Target.getTargets":
          result = { targetInfos: [{ targetId: "page", type: "page" }] };
          break;
        case "Target.attachToTarget":
          result = { sessionId: "session" };
          break;
        case "Page.navigate":
          this.emit({
            method: "Fetch.requestPaused",
            sessionId,
            params: {
              requestId: "nav",
              request: { url: source },
              resourceType: "Document",
            },
          });
          if (this.calls.includes("Network.enable")) {
            this.emit({
              method: "Network.responseReceived",
              sessionId,
              params: {
                type: "Stylesheet",
                response: { url: `${source}missing.css`, status: 404 },
              },
            });
            this.emit({
              method: "Runtime.consoleAPICalled",
              sessionId,
              params: {
                type: "error",
                args: [{ value: "fixture console error" }],
              },
            });
          }
          break;
        case "Emulation.setDeviceMetricsOverride":
          this.widths.push(params.width);
          break;
        case "Emulation.setEmulatedMedia":
          this.dark = params.features[0]?.value === "dark";
          break;
        case "Accessibility.getFullAXTree":
          result = {
            nodes: [
              { nodeId: "root", role: { value: "RootWebArea" }, ignored: false },
              {
                nodeId: "button",
                parentId: "root",
                role: { value: "button" },
                name: { value: "Search" },
                ignored: false,
              },
            ],
          };
          break;
        case "Input.insertText":
          this.value = params.text;
          break;
        case "Input.dispatchKeyEvent":
          if (params.type === "keyDown") this.value += params.text;
          if (params.type === "keyDown" && params.key === "Enter") {
            this.expanded = true;
            this.emit({
              method: "Fetch.requestPaused",
              sessionId,
              params: {
                requestId: "action",
                request: { url: `${source}write` },
                resourceType: "Fetch",
              },
            });
          }
          if (params.type === "rawKeyDown" && params.key === "Escape") this.expanded = false;
          break;
        case "Runtime.evaluate": {
          const expression = String(params.expression);
          let value: unknown = true;
          if (expression.startsWith("location.origin")) value = source;
          else if (expression === "location.href") value = source;
          else if (expression.includes("function focusProbeTarget")) value = null;
          else if (expression.includes("const focusStyleFingerprint"))
            value = {
              total: 1,
              items: [{ index: 0, role: "button", name: "Menu", path: "button#menu", hasAriaExpanded: true }],
            };
          else if (expression.includes("const controlsId ="))
            value = {
              expanded: String(this.expanded),
              checked: null,
              selected: null,
              pressed: null,
              open: null,
              controls: { id: "nav", exists: true, visible: this.expanded },
              liveText: "",
              layoutSignature: "1",
            };
          else if (expression.includes("const fpTarget =")) value = { ix: 0, fingerprint: "menu" };
          else if (expression.includes("maxTouchPoints: navigator.maxTouchPoints"))
            value = { width: 390, height: 844, viewportMeta: null, maxTouchPoints: null, coarsePointer: false };
          else if (expression.includes("function beginTouchProbe"))
            value = { from: { x: 20, y: 20 }, to: { x: 20, y: 20 } };
          else if (expression === "window.__vlmkitTouchProbe.finish()")
            value = { events: [], scrollLeftDelta: 0, scrollTopDelta: 0, stateChanged: false };
          else if (expression.includes("function readPreference"))
            value = {
              observed: { reduce: false, noPreference: true, css: false },
              styles: { styles: [], truncated: false },
            };
          else if (expression.includes("function compareCssPreference")) {
            const media = { mediaText: "(min-width: 200px) and (prefers-reduced-motion: reduce)" };
            const original = media.mediaText;
            value = runInNewContext(expression, {
              document: {
                styleSheets: [{ cssRules: [{ media, cssRules: [] }] }],
                querySelectorAll: () => [{ id: "sample", localName: "div" }],
              },
              getComputedStyle: () => ({
                animationName: media.mediaText.includes("(min-width: 0px)") ? "none" : "pulse",
                animationDuration: "1s",
                animationPlayState: "running",
                transitionProperty: media.mediaText.includes("(min-width: 0px)") ? "none" : "transform",
                transitionDuration: "2s",
              }),
            });
            assert.equal(media.mediaText, original);
          } else if (expression.includes("gridColumnCount")) value = { horizontalOverflow: 0, elements: [] };
          else if (expression.includes("CLASS_CANDIDATES"))
            value = { strategy: "media", mediaRules: 1, unreadableSheets: 0 };
          else if (expression.includes("function animationSamples")) {
            class Effect {
              target = {
                localName: "button",
                id: "sample",
                getBoundingClientRect: () => ({
                  x: 0,
                  y: 0,
                  width: 30,
                  height: 20,
                }),
              };
              getComputedTiming() {
                return { delay: 100, activeDuration: 1000 };
              }
            }
            const timeline = {};
            const animation = { effect: new Effect(), timeline, currentTime: 100, pause() {} };
            value = runInNewContext(expression, {
              document: { timeline, getAnimations: () => [animation] },
              Element: class {},
              KeyframeEffect: Effect,
              getComputedStyle: () => ({ opacity: (animation.currentTime - 100) / 1000, transform: "none" }),
            });
          } else if (expression.includes("__vlmkitHandlerLimitReached")) {
            value = {
              initialized: this.calls.includes("Page.addScriptToEvaluateOnNewDocument"),
              elements: [{ path: "button#sample", text: "Play", types: { click: 1 }, visible: true }],
              globals: {},
              total: 1,
              controls: 1,
              truncated: false,
            };
          } else if (expression.includes("contrast: collect(")) {
            const observedWidth = this.widths.at(-1);
            value = Object.fromEntries(
              Object.entries({
                blocks: [],
                clip: [],
                collapse: [],
                protrusions: [],
                alignment: [],
                occlusions: [],
                contrast: { samples: [] },
                resources: { brokenImages: [], brokenFonts: [] },
                scroll: {
                  elements: [],
                  page: {
                    viewportWidth: observedWidth,
                    viewportHeight: 128,
                    scrollWidth: observedWidth,
                    scrollHeight: 128,
                    overflowOffenders: [],
                  },
                },
              }).map(([name, data]) => [name, { ok: true, data }]),
            );
          } else if (expression.includes("target.scrollTo")) this.top = 240;
          else if (expression.startsWith("new Promise(resolve => requestAnimationFrame")) value = true;
          else if (params.awaitPromise) {
            value = {
              pageScrolled: 240,
              stickyFixed: [
                {
                  selector: "#nav",
                  position: "sticky",
                  stickyTopPx: 0,
                  before: { x: 0, y: 20, width: 128, height: 20 },
                  after: { x: 0, y: 0, width: 128, height: 20 },
                  documentTop: 20,
                },
              ],
              snaps: [],
            };
          } else if (expression.includes("function stableSelector")) {
            const expect = JSON.parse(expression.slice(expression.lastIndexOf(")({") + 2, -1)).expect ?? [];
            value = {
              focused: "#field",
              assertions: expect.map((spec: { assert: string; equals?: string; top?: number }) => ({
                assert: spec,
                actual: spec.assert === "value" ? this.value : `top=${this.top}, left=0`,
                passed: spec.assert === "value" ? spec.equals === this.value : spec.top === this.top,
              })),
            };
          }
          result = { result: { value } };
          break;
        }
        case "Page.captureScreenshot":
          if (abortCapture) return this.close(1006);
          result = { data: currentPng };
          if (this.calls.includes("Emulation.setEmulatedMedia") && !this.dark) result = { data: baselinePng };
      }
      this.emit({ id, sessionId, result });
    }
  }
  const upgrade = vi.fn(async (url: URL, init: RequestInit) => {
    assert.equal(
      url.href,
      `https://api.cloudflare.com/client/v4/accounts/${browserId}/browser-run/devtools/browser?browser=kitesurf`,
    );
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer browser-test-token");
    assert.equal(init.redirect, "error");
    const socket = new LocalSocket();
    sockets.push(socket);
    return { status: 101, webSocket: socket };
  });
  vi.stubGlobal("fetch", upgrade);
  const script = vi.fn(env.BROWSER.script);
  const client = new Client({ name: "direct-kitesurf-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) =>
      worker.fetch(new Request(input, init), {
        ...env,
        BROWSER: { ...env.BROWSER, script },
        VLMKIT_KITESURF_TRANSPORT: "websocket",
        VLMKIT_BROWSER_RUN_ACCOUNT_ID: browserId,
        VLMKIT_BROWSER_RUN_TOKEN: "browser-test-token",
      }),
    requestInit: { headers: { authorization: "Bearer test-token" } },
  });
  await client.connect(transport);
  try {
    const flow = {
      steps: [
        {
          do: { action: "fill", selector: "#field", value: "日本語" },
          expect: [{ assert: "value", selector: "#field", equals: "日本語" }],
        },
        {
          do: { action: "type", selector: "#field", text: "a" },
          expect: [{ assert: "value", selector: "#field", equals: "日本語a" }],
        },
        { do: { action: "scroll", top: 240 }, observe: { screenshot: true }, expect: [{ assert: "scroll", top: 240 }] },
      ],
    };
    const call = async () =>
      CallToolResultSchema.parse(await client.callTool({ name: "verify_flow", arguments: { source, flow } }));
    const completed = await call();
    assert.equal(completed.isError, false, JSON.stringify(completed.content[0]));
    assert.equal(completed.structuredContent?.passed, 3);
    assert.equal(completed.content[1]?.type, "image");
    assert.equal(sockets[0]?.readyState, WebSocket.CLOSED);
    assert.equal(sockets[0]?.calls.filter((method) => method === "Page.navigate").length, 1);

    abortCapture = true;
    const interrupted = await call();
    assert.equal(interrupted.isError, true);
    assert.equal(interrupted.structuredContent?.passed, 2);
    assert.match(String(interrupted.structuredContent?.interruption), /1006/);
    assert.match(JSON.stringify(interrupted.structuredContent?.steps), /top=240/);
    assert.equal(sockets[1]?.calls.filter((method) => method === "Input.insertText").length, 1);
    const scroll = CallToolResultSchema.parse(await client.callTool({ name: "check_scroll", arguments: { source } }));
    assert.equal(scroll.isError, false, JSON.stringify(scroll.content[0]));
    assert.equal(scroll.structuredContent?.engagedSticky, 1);
    assert.deepEqual(scroll.structuredContent?.issues, []);
    assert.equal(upgrade.mock.calls.length, 3);
    assert.equal(script.mock.calls.length, 0);

    abortCapture = false;
    const directTool = async (name: string, args: Record<string, unknown>) =>
      CallToolResultSchema.parse(await client.callTool({ name, arguments: { source, ...args } }));
    const breakpoints = await directTool("check_breakpoints", { breakpoints: [768], height: 700, liveResize: true });
    assert.equal(breakpoints.isError, false, JSON.stringify(breakpoints.content[0]));
    assert.equal(breakpoints.structuredContent?.coverage, "live-resize");
    assert.equal(sockets[3]?.calls.filter((method) => method === "Page.navigate").length, 1);
    assert.deepEqual(sockets[3]?.widths, [767, 768, 769]);

    const integrity = await directTool("check_integrity", { viewport, diagnostics: true });
    assert.equal(integrity.structuredContent?.verdict, "defects");
    assert.match(JSON.stringify(integrity.structuredContent?.findings), /failed-stylesheet/);
    assert.match(JSON.stringify(integrity.structuredContent?.findings), /fixture console error/);
    assert.ok(sockets[4]!.calls.indexOf("Network.enable") < sockets[4]!.calls.indexOf("Page.navigate"));

    const theme = await directTool("check_theme", { viewport, screenshot: true });
    assert.equal(theme.structuredContent?.themePixelDelta, 1);
    assert.deepEqual(
      theme.content.map(({ type }) => type),
      ["text", "image", "image"],
    );
    assert.equal(sockets[5]?.calls.filter((method) => method === "Page.navigate").length, 1);

    const ax = await directTool("scan_a11y", { viewport, screenshot: true });
    assert.equal(ax.structuredContent?.totalNodes, 2);
    assert.match(JSON.stringify(ax.structuredContent?.nodes), /Search/);
    assert.equal(ax.content[1]?.type, "image");

    const animation = await directTool("check_animation", { viewport });
    const { animations } = animation.structuredContent as { animations: { samples: { opacity: number }[] }[] };
    assert.deepEqual(
      animations[0]?.samples.map(({ opacity }) => opacity),
      [0.1, 0.5, 0.9],
    );
    const handlers = await directTool("scan_handlers", { viewport });
    assert.equal(handlers.structuredContent?.verdict, "measured");
    assert.match(JSON.stringify(handlers.structuredContent?.elements), /"click":1/);
    assert.ok(
      sockets[8]!.calls.indexOf("Page.addScriptToEvaluateOnNewDocument") < sockets[8]!.calls.indexOf("Page.navigate"),
    );
    const interaction = await directTool("check_interactions", { viewport, settleMs: 0 });
    assert.equal(interaction.structuredContent?.blockedRequests, 1);
    assert.match(JSON.stringify(interaction.structuredContent?.elements), /"expanded":\["false","true"\]/);
    assert.match(JSON.stringify(interaction.structuredContent?.elements), /"closed":true/);
    assert.ok(sockets[9]!.calls.includes("Fetch.failRequest"));

    const mobile = await directTool("check_mobile", { gesture: { selector: "#target" } });
    assert.equal(mobile.structuredContent?.verdict, "not-judged");
    assert.equal(mobile.structuredContent?.replay, undefined);
    assert.equal(sockets[10]?.calls.filter((method) => method === "Input.dispatchTouchEvent").length, 2);

    const reduced = await directTool("check_animation", { viewport, reducedMotion: "native" });
    assert.equal(reduced.structuredContent?.verdict, "partial");
    assert.match(JSON.stringify(reduced.structuredContent?.preference), /"verdict":"not-judged"/);
    const css = await directTool("check_animation", { viewport, reducedMotion: "css" });
    const preference = css.structuredContent?.preference as {
      verdict: string;
      baseline: { styles: unknown[] };
      reduced: { styles: unknown[] };
      changes: unknown;
    };
    assert.equal(preference.verdict, "measured");
    assert.match(JSON.stringify(preference.baseline.styles), /"name":"pulse"/);
    assert.deepEqual(preference.reduced.styles, []);
    assert.deepEqual(preference.changes, [
      {
        index: 0,
        target: "#sample",
        animation: { before: { name: "pulse", duration: "1s", playState: "running" }, after: null },
        transition: { before: { property: "transform", duration: "2s" }, after: null },
      },
    ]);
    assert.equal(script.mock.calls.length, 0);
  } finally {
    await client.close();
    vi.unstubAllGlobals();
  }
});

test("verify_flow reports the viewport and captures the open state in the same Kitesurf run", async () => {
  const { env } = fixture();
  const source = "https://example.com/";
  const events: string[] = [];
  const drawer = { x: 12, y: 32, width: 280, height: 96 };
  let screenshotFails = false;
  const script = vi.fn(async (code: string) => {
    let resume: (() => void) | undefined;
    let open = false;
    const result = await runInNewContext(code, { URL, setTimeout })({
      on(_event: string, callback: (event: unknown) => void) {
        resume = () => callback({ requestId: "page", request: { url: source }, resourceType: "Document" });
      },
      async send(method: string, params: Record<string, unknown>) {
        if (method === "Emulation.setDeviceMetricsOverride") events.push(`${params.width}x${params.height}`);
        if (method === "Page.navigate") resume?.();
        if (method === "Input.dispatchKeyEvent" && params.type === "keyUp") {
          open = params.key === "Enter";
          events.push(String(params.key));
        }
        if (method === "Page.captureScreenshot") {
          assert.equal(open, true);
          events.push("screenshot");
          if (screenshotFails) throw new Error("Screenshot protocol failure");
          return { data: currentPng };
        }
        if (method !== "Runtime.evaluate") return {};
        const expression = String(params.expression);
        if (expression.startsWith("location.origin")) return { result: { value: source } };
        if (expression.includes("element.focus()")) return { result: { value: true } };
        const focused = open ? "#drawer > a:nth-of-type(2)" : "#menu";
        events.push(focused);
        return {
          result: {
            value: {
              focused,
              assertions: [],
              ...(open ? { boxes: [{ selector: "#drawer", rect: drawer }] } : {}),
            },
          },
        };
      },
    });
    return Response.json({ success: true, result });
  });
  const client = new Client({ name: "flow-evidence-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => worker.fetch(new Request(input, init), { ...env, BROWSER: { ...env.BROWSER, script } }),
    requestInit: { headers: { authorization: "Bearer test-token" } },
  });
  await client.connect(transport);
  const viewport = { width: 375, height: 700 };
  const flow = {
    steps: [
      { do: { action: "press", key: "Enter", selector: "#menu" }, observe: { boxes: ["#drawer"], screenshot: true } },
      { do: { action: "press", key: "Escape" } },
    ],
  };
  try {
    const observed = CallToolResultSchema.parse(
      await client.callTool({ name: "verify_flow", arguments: { source, viewport, flow } }),
    );
    assert.equal(observed.isError, false);
    assert.deepEqual(observed.structuredContent?.viewport, viewport);
    const steps = observed.structuredContent?.steps as Record<string, unknown>[];
    assert.equal(steps[0]?.focused, "#drawer > a:nth-of-type(2)");
    assert.deepEqual(steps[0]?.boxes, [{ selector: "#drawer", rect: drawer }]);
    assert.deepEqual(steps[0]?.screenshot, { contentIndex: 1, mimeType: "image/png" });
    assert.equal(steps[1]?.focused, "#menu");
    assert.deepEqual(observed.content[1], { type: "image", mimeType: "image/png", data: currentPng });
    assert.equal(JSON.stringify(observed.structuredContent).includes(currentPng), false);
    assert.deepEqual(events, ["375x700", "Enter", "#drawer > a:nth-of-type(2)", "screenshot", "Escape", "#menu"]);
    assert.equal(script.mock.calls.length, 1);

    const conflict = await client.callTool({
      name: "verify_flow",
      arguments: { source, viewport, flow: { ...flow, viewport: { width: 1280, height: 800 } } },
    });
    assert.equal(conflict.isError, true);
    assert.match(JSON.stringify(conflict.content), /conflict.*flow.viewport/i);
    assert.equal(script.mock.calls.length, 1);

    screenshotFails = true;
    const partial = CallToolResultSchema.parse(
      await client.callTool({ name: "verify_flow", arguments: { source, flow: { ...flow, viewport } } }),
    );
    assert.equal(partial.isError, true);
    assert.deepEqual(partial.structuredContent?.viewport, viewport);
    const partialSteps = partial.structuredContent?.steps as Record<string, unknown>[];
    assert.equal(partialSteps.length, 1);
    assert.deepEqual(partialSteps[0]?.boxes, [{ selector: "#drawer", rect: drawer }]);
    assert.match(String(partialSteps[0]?.observationError), /Screenshot protocol failure/);
  } finally {
    await client.close();
  }
});

test("Kitesurf reuses the keyboard driver for flow presses and focus-order findings", async () => {
  const { env } = fixture();
  const source = "https://example.com/";
  const keys: Record<string, unknown>[] = [];
  const focusAtKeyCount: number[] = [];
  const script = vi.fn(async (code: string) => {
    let resume: (() => void) | undefined;
    let tab = -1;
    const samples = ["button#a", "button#b", "button#b"];
    const result = await runInNewContext(code, { URL, setTimeout })({
      on(_event: string, callback: (event: unknown) => void) {
        resume = () => callback({ requestId: "page", request: { url: source }, resourceType: "Document" });
      },
      async send(method: string, params: Record<string, unknown>) {
        if (method === "Page.navigate") resume?.();
        if (method === "Input.dispatchKeyEvent") {
          keys.push(params);
          if (params.key === "Tab" && params.type === "rawKeyDown") tab++;
        }
        if (method !== "Runtime.evaluate") return {};
        const expression = String(params.expression);
        if (expression.startsWith("location.origin")) return { result: { value: source } };
        if (expression.includes("element.focus()") && expression.endsWith('("button#b")')) {
          focusAtKeyCount.push(keys.length);
          return { result: { value: true } };
        }
        if (expression.includes("function focused")) {
          if (script.mock.calls.length === 3 && tab === 2) throw new Error("CDP disconnected");
          const path = samples[tab];
          const value = path
            ? {
                path,
                tag: "button",
                text: path,
                bbox: { x: 0, y: tab === 0 ? 0 : 20, width: 50, height: 20 },
                tabindexAttr: null,
                pinned: false,
              }
            : null;
          return { result: { value } };
        }
        return { result: { value: { focused: "button#b", assertions: [] } } };
      },
    });
    return Response.json({ success: true, result });
  });
  const client = new Client({ name: "focus-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => worker.fetch(new Request(input, init), { ...env, BROWSER: { ...env.BROWSER, script } }),
    requestInit: { headers: { authorization: "Bearer test-token" } },
  });
  await client.connect(transport);
  try {
    const pressed = await client.callTool({
      name: "verify_flow",
      arguments: { source, flow: { steps: [{ do: { action: "press", key: "Shift+Tab", selector: "button#b" } }] } },
    });
    assert.equal(pressed.isError, false, JSON.stringify(pressed.content));
    assert.deepEqual(focusAtKeyCount, [0]);
    assert.deepEqual(
      keys.map(({ type, key, modifiers }) => [type, key, modifiers]),
      [
        ["rawKeyDown", "Shift", 8],
        ["rawKeyDown", "Tab", 8],
        ["keyUp", "Tab", 8],
        ["keyUp", "Shift", 0],
      ],
    );
    const focus = await client.callTool({ name: "check_a11y_focus", arguments: { source, maxSteps: 4 } });
    const report = focus.structuredContent as { steps: { path: string }[]; findings: { kind: string }[] };
    assert.deepEqual(
      report.steps.map(({ path }) => path),
      ["button#a", "button#b", "button#b"],
    );
    assert.deepEqual(
      report.findings.map(({ kind }) => kind),
      ["trap"],
    );
    assert.equal(focus.isError, true);
    assert.equal(script.mock.calls.length, 2);

    const interrupted = await client.callTool({ name: "check_a11y_focus", arguments: { source, maxSteps: 4 } });
    assert.equal(interrupted.isError, true);
    assert.match(
      JSON.stringify(interrupted.structuredContent),
      /"verdict":"not-judged","interruption":"Error: CDP disconnected"/,
    );
    const partial = interrupted.structuredContent as { steps: { path: string }[] };
    assert.deepEqual(
      partial.steps.map(({ path }) => path),
      ["button#a", "button#b"],
    );
  } finally {
    await client.close();
  }
});

test("Kitesurf stdio exposes only compatible tools and sends local manifest contents", async () => {
  const { env, quickAction } = fixture();
  const http = createServer(async (request, reply) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const headers = new Headers();
    for (const [name, value] of request.headersDistinct ? Object.entries(request.headersDistinct) : []) {
      for (const part of value ?? []) headers.append(name, part);
    }
    const response = await worker.fetch(
      new Request(`http://localhost${request.url}`, {
        method: request.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined,
      }),
      env,
    );
    reply.writeHead(response.status, Object.fromEntries(response.headers));
    reply.end(await response.text());
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  const address = http.address();
  assert.ok(address && typeof address !== "string");
  const tmp = await mkdtemp(join(tmpdir(), "vlmkit-kitesurf-test-"));
  const client = new Client({ name: "stdio-profile-test", version: "1.0.0" });
  try {
    const server = await createKitesurfStdioServer({
      VLMKIT_KITESURF_MCP_URL: `http://127.0.0.1:${address.port}/mcp`,
      VLMKIT_MCP_TOKEN: env.VLMKIT_MCP_TOKEN,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map(({ name }) => name),
      [
        "check_accessible_names",
        "check_layout",
        "check_copy",
        "verify_flow",
        "check_a11y_focus",
        "check_scroll",
        ...staticTools,
        ...widthTools,
        ...extraTools,
      ],
    );
    assert.match(
      JSON.stringify(tools.find(({ name }) => name === "check_copy")!.inputSchema),
      /Local path to the copy manifest/,
    );
    const manifest = join(tmp, "manifest.md");
    await writeFile(manifest, "# Required\n- Ready\n- Not present\n");
    const copy = await client.callTool({ name: "check_copy", arguments: { source: "https://example.com/", manifest } });
    const report = copy.structuredContent as { missingLines: string[] };
    assert.deepEqual(report.missingLines, ["Not present"]);
    await assert.rejects(
      client.callTool({ name: "capture_screenshot", arguments: { url: "https://example.com/" } }),
      /Unavailable/,
    );
    assert.equal(quickAction.mock.calls.length, 1);
  } finally {
    await client.close();
    await new Promise<void>((done, reject) => http.close((error) => (error ? reject(error) : done())));
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Kitesurf checks breakpoint neighbours once and uses authored CSS to discover widths", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const source = "https://example.com/boundary";
    const result = await client.callTool({ name: "check_breakpoints", arguments: { source } });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.structuredContent), /boundary-gap/);
    assert.deepEqual(
      quickAction.mock.calls.map(([, options]) => options.viewport.width),
      [1280, 767, 768, 769],
    );
  } finally {
    await client.close();
  }
});

test("Kitesurf exposes static reset branches and the CLI style snapshot format", async () => {
  const { client, transport } = fixture();
  await client.connect(transport);
  try {
    const source = "https://example.com/";
    const reset = await client.callTool({
      name: "check_reset",
      arguments: { source, uas: ["chromium", "webkit"], resets: ["none"], viewports: [375] },
    });
    const measured = reset.structuredContent as { coverage: string; matrices: { branches: { id: string }[] }[] };
    assert.equal(measured.coverage, "veriss-model");
    assert.deepEqual(
      measured.matrices[0]?.branches.map(({ id }) => id),
      ["chromium:none", "webkit:none"],
    );
    const style = await client.callTool({ name: "scan_style", arguments: { source } });
    assert.equal(style.isError, false);
    assert.match(JSON.stringify(style.structuredContent), /vlmkit-style-snapshot\/1/);
  } finally {
    await client.close();
  }
});

test("Kitesurf contrast reports selector allow rules that matched nothing", async () => {
  const { client, transport } = fixture();
  await client.connect(transport);
  try {
    const result = await client.callTool({
      name: "check_a11y_contrast",
      arguments: { source: "https://example.com/", allow: [".hint;approved exception"] },
    });
    const report = result.structuredContent as { unusedAllow: string[] };
    assert.deepEqual(report?.unusedAllow, [".hint;approved exception"]);
  } finally {
    await client.close();
  }
});

test("Kitesurf reports responsive and motion findings and uses the shared touch exceptions", async () => {
  const { client, transport } = fixture();
  await client.connect(transport);
  try {
    const source = "https://example.com/";
    const responsive = await client.callTool({
      name: "check_responsive",
      arguments: { source, viewports: [375, 768] },
    });
    assert.equal(responsive.isError, true);
    assert.match(JSON.stringify(responsive.structuredContent), /page-overflow-x/);
    const motion = await client.callTool({ name: "check_motion", arguments: { source } });
    assert.equal(motion.isError, true);
    assert.match(JSON.stringify(motion.structuredContent), /missing-reduced-motion/);
    const aa = await client.callTool({ name: "check_a11y_touch", arguments: { source } });
    assert.equal(aa.isError, false);
    assert.match(JSON.stringify(aa.structuredContent), /spacing/);
    const aaa = await client.callTool({ name: "check_a11y_touch", arguments: { source, level: "AAA" } });
    assert.equal(aaa.isError, true);
    assert.match(JSON.stringify(aaa.structuredContent), /"required":44/);
  } finally {
    await client.close();
  }
});

test("Kitesurf audits same-origin PNG assets, region pairs and offline accessibility trees", async () => {
  const { client, transport } = fixture();
  const download = vi.fn(async (request: URL | RequestInfo, options?: RequestInit) => {
    assert.equal(new URL(String(request)).origin, "https://example.com");
    assert.equal(options?.redirect, "error");
    if (String(request).endsWith(".png")) {
      return new Response(Buffer.from(baselinePng, "base64"), { headers: { "content-type": "image/png" } });
    }
    return Response.json({
      format: "vlmkit-a11y/1",
      viewport,
      nodes: [{ path: "button[0]", role: "button", rect: { left: 10, top: 10, width: 40, height: 40 } }],
    });
  });
  vi.stubGlobal("fetch", download);
  await client.connect(transport);
  try {
    const source = "https://example.com/baseline";
    const target = "https://example.com/reference.png";
    const asset = await client.callTool({
      name: "check_asset",
      arguments: { source: target, slot: { w: 128, h: 128 } },
    });
    assert.match(JSON.stringify(asset.structuredContent), /"width":128/);
    const region = await client.callTool({
      name: "check_equivalence",
      arguments: { source, target, regions: ["0,0,16x16"] },
    });
    assert.equal(region.isError, false);
    assert.match(JSON.stringify(region.structuredContent), /"measuredDelta":0/);
    assert.equal((region.content as Array<{ type: string }>)[1]?.type, "image");
    const tree = await client.callTool({
      name: "check_a11y_tree",
      arguments: { source: "https://example.com/tree.json" },
    });
    assert.equal(tree.isError, true);
    assert.match(JSON.stringify(tree.structuredContent), /"unlabelled":\[\{"path":"button\[0\]"/);
    const outside = await client.callTool({
      name: "check_asset",
      arguments: { source: "https://example.net/image.png" },
    });
    assert.equal(outside.isError, true);
    assert.equal(download.mock.calls.length, 3);
  } finally {
    await client.close();
    vi.unstubAllGlobals();
  }
});

test("Kitesurf reports a component's computed style drift and allows deliberate variants", async () => {
  const { client, transport } = fixture();
  await client.connect(transport);
  try {
    const args = { source: "https://example.com/", selector: ".card" };
    const drift = await client.callTool({ name: "check_drift_component", arguments: args });
    assert.equal(drift.isError, true);
    assert.match(JSON.stringify(drift.structuredContent), /"property":"color","reference":"red","candidate":"blue"/);
    const variant = await client.callTool({
      name: "check_drift_component",
      arguments: { ...args, allow: ["color@.featured;intentional accent"] },
    });
    assert.equal(variant.isError, false);
    assert.match(JSON.stringify(variant.structuredContent), /intentional accent/);
  } finally {
    await client.close();
  }
});

test("Kitesurf judges text inflation with one page render", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const result = await client.callTool({
      name: "stress_i18n",
      arguments: { source: "https://example.com/", inflate: 2 },
    });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.structuredContent), /horizontal-overflow/);
    assert.equal(quickAction.mock.calls.length, 1);
  } finally {
    await client.close();
  }
});

test("remote MCP inspects Kitesurf elements and checks their rendered boxes at the requested viewport", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const page = { url: "https://example.com/", viewport };
    const inspected = await client.callTool({
      name: "inspect_elements",
      arguments: { ...page, selectors: ["h1"] },
    });
    assert.deepEqual(inspected.structuredContent, {
      browser: "kitesurf",
      viewport,
      elements: [
        { selector: "h1", count: 1, matches: [{ left: 0, top: 0, width: 128, height: 25, text: "Kitesurf" }] },
      ],
    });
    const checked = await client.callTool({
      name: "check_box_layout",
      arguments: {
        ...page,
        rules: [
          { selector: "h1", fullWidth: true, above: ".item" },
          { selector: ".item", count: 2, perRow: 2, minHeight: 40 },
        ],
      },
    });
    assert.equal(checked.isError, true);
    const report = checked.structuredContent as {
      passed: number;
      results: Array<{ checks: Array<{ name: string; passed: boolean }> }>;
    };
    assert.equal(report.passed, 1);
    assert.deepEqual(
      report.results[1]?.checks.map(({ name, passed }) => [name, passed]),
      [
        ["count", true],
        ["minHeight", false],
        ["perRow", true],
      ],
    );
    assert.deepEqual(quickAction.mock.calls[1], [
      "scrape",
      {
        browser: "kitesurf",
        url: page.url,
        viewport,
        allowRequestPattern: ["^https://example\\.com/"],
        gotoOptions: { waitUntil: "load", timeout: 15_000 },
        elements: [{ selector: "h1" }, { selector: ".item" }],
      },
    ]);
    const incomplete = await client.callTool({
      name: "check_box_layout",
      arguments: {
        ...page,
        rules: [{ selector: ".omitted", count: 1 }],
      },
    });
    assert.equal(incomplete.isError, true);
    assert.match(JSON.stringify(incomplete.content), /incomplete or duplicate selector measurements/);
  } finally {
    await client.close();
  }
});

test("remote MCP checks required copy, forbidden copy and placeholders using Kitesurf text", async () => {
  const { client, transport } = fixture();
  await client.connect(transport);
  try {
    const page = { url: "https://example.com/", viewport };
    const result = await client.callTool({
      name: "check_element_copy",
      arguments: {
        ...page,
        required: ["New copy", "Refunds"],
        forbidden: ["Old price"],
      },
    });
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, {
      browser: "kitesurf",
      viewport,
      selector: "body",
      done: false,
      missingLines: ["Refunds"],
      forbiddenFound: ["Old price"],
      placeholders: ["TODO"],
    });
    const valid = await client.callTool({
      name: "check_element_copy",
      arguments: {
        ...page,
        selector: "h1",
        required: ["Kitesurf"],
      },
    });
    assert.equal(valid.isError, false);
    const ambiguous = await client.callTool({
      name: "check_element_copy",
      arguments: {
        ...page,
        selector: ".item",
        required: ["Buy"],
      },
    });
    assert.equal(ambiguous.isError, true);
    assert.match(JSON.stringify(ambiguous.content), /must match exactly one element/);
  } finally {
    await client.close();
  }
});

test("remote MCP checks names from a full Kitesurf accessibility tree and rejects missing evidence", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const page = { url: "https://example.com/", viewport };
    const bad = await client.callTool({ name: "check_accessible_names", arguments: page });
    assert.equal(bad.isError, true);
    const report = bad.structuredContent as { issues: Array<{ rule: string }> };
    assert.deepEqual(
      report.issues.map(({ rule }) => rule),
      ["label-missing", "img-alt-missing"],
    );
    assert.deepEqual(quickAction.mock.calls[0], [
      "accessibilityTree",
      {
        browser: "kitesurf",
        url: page.url,
        viewport,
        allowRequestPattern: ["^https://example\\.com/"],
        gotoOptions: { waitUntil: "load", timeout: 15_000 },
        interestingOnly: false,
      },
    ]);
    const good = await client.callTool({
      name: "check_accessible_names",
      arguments: { ...page, url: "https://example.com/accessible" },
    });
    assert.equal(good.isError, false);
    assert.deepEqual(good.structuredContent, { browser: "kitesurf", viewport, done: true, issues: [] });
    const missing = await client.callTool({ name: "check_accessible_names", arguments: { ...page, root: "#absent" } });
    assert.equal(missing.isError, true);
    assert.match(JSON.stringify(missing.content), /no accessibility tree/);
    const gone = await client.callTool({
      name: "check_accessible_names",
      arguments: { ...page, url: "https://example.com/gone" },
    });
    assert.equal(gone.isError, true);
    assert.match(JSON.stringify(gone.content), /could not load the page \(HTTP 404\)/);
  } finally {
    await client.close();
  }
});

test("auth, browser origins, and both comparison URLs are checked before rendering", async () => {
  const { client, transport, env, quickAction } = fixture();
  assert.equal((await worker.fetch(new Request(endpoint, { method: "POST" }), env)).status, 401);
  assert.equal(
    (
      await worker.fetch(
        new Request(endpoint, {
          method: "POST",
          headers: { authorization: "Bearer test-token", origin: "https://unrelated.example" },
        }),
        env,
      )
    ).status,
    403,
  );
  await client.connect(transport);
  try {
    const diff = await client.callTool({
      name: "compare_screenshots",
      arguments: { baseline: "https://example.com/baseline", current: "https://example.com.invalid/", viewport },
    });
    assert.equal(diff.isError, true);
    assert.match(JSON.stringify(diff.content), /URL must use HTTPS on VLMKIT_ALLOWED_ORIGIN/);
    assert.equal(quickAction.mock.calls.length, 0);
  } finally {
    await client.close();
  }
});

test("one hosted MCP can check multiple origins while each browser load has its own request filter", async () => {
  const { client, transport, quickAction } = fixture({
    VLMKIT_ALLOWED_ORIGINS: "https://example.com, https://preview.example.net/",
  });
  await client.connect(transport);
  try {
    const diff = await client.callTool({
      name: "compare_screenshots",
      arguments: { baseline: "https://example.com/baseline", current: "https://preview.example.net/current", viewport },
    });
    assert.equal(diff.isError, false);
    assert.deepEqual(
      quickAction.mock.calls.map(([, options]) => (options as { allowRequestPattern?: string[] }).allowRequestPattern),
      [["^https://example\\.com/"], ["^https://preview\\.example\\.net/"]],
    );
  } finally {
    await client.close();
  }
});

test("the hosted MCP rejects a malformed origin configuration", async () => {
  const { env, quickAction } = fixture({ VLMKIT_ALLOWED_ORIGINS: "https://example.com/path" });
  const response = await worker.fetch(
    new Request(endpoint, {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
    }),
    env,
  );
  assert.equal(response.status, 503);
  assert.equal(quickAction.mock.calls.length, 0);
});

test("static batch shares one render and keeps results when one measurement fails", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const source = "https://example.com/";
    const result = await client.callTool({
      name: "check_static",
      arguments: { source, viewport: { width: 375, height: 700 }, checks: ["scan_scroll", "check_design"] },
    });
    assert.equal(quickAction.mock.calls.length, 1);
    assert.equal(result.isError, true);
    const batch = result.structuredContent as { reports: unknown };
    assert.match(JSON.stringify(batch.reports), /page-overflow-x/);
    assert.match(JSON.stringify(batch.reports), /"verdict":"not-judged","error":"design: test probe unavailable"/);
    const individual = await client.callTool({
      name: "scan_scroll",
      arguments: { source, viewport: { width: 375, height: 700 } },
    });
    assert.equal((individual.structuredContent as { coverage: string }).coverage, "initial-render");
    assert.equal(quickAction.mock.calls.length, 2);
  } finally {
    await client.close();
  }
});

test("Kitesurf integrity accepts the local MCP's viewport options and merges findings across widths", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const source = "https://example.com/";
    const result = await client.callTool({
      name: "check_integrity",
      arguments: { source, viewports: [375, 768, 375] },
    });
    const report = result.structuredContent as { findings: { kind: string; viewports: number[] }[] };
    assert.equal(result.isError, true);
    assert.deepEqual(report.findings.find(({ kind }) => kind === "page-overflow-x")?.viewports, [768, 375]);
    assert.deepEqual(
      quickAction.mock.calls.map(([, options]) => options.viewport.width),
      [768, 375],
    );

    const allowed = await client.callTool({
      name: "check_integrity",
      arguments: { source, viewport: "375x700", allow: ["page-overflow-x@375;intentional fixture"] },
    });
    assert.equal(allowed.isError, false);
    assert.match(JSON.stringify((allowed.structuredContent as { exempted: unknown }).exempted), /intentional fixture/);
    assert.deepEqual(quickAction.mock.calls[2]?.[1].viewport, { width: 375, height: 700 });
  } finally {
    await client.close();
  }
});

test("Kitesurf integrity can check the viewport pixels for blank renders", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const result = await client.callTool({
      name: "check_integrity",
      arguments: { source: "https://example.com/baseline", viewport, pixels: true },
    });
    assert.equal(result.isError, true);
    const report = result.structuredContent as { findings: { kind: string }[]; skippedRules: string[] };
    assert.ok(report?.findings.some(({ kind }) => kind === "degenerate-render"));
    assert.ok(!report.skippedRules.includes("degenerate-render"));
    assert.deepEqual(
      quickAction.mock.calls.map(([action]) => action),
      ["content", "screenshot"],
    );
  } finally {
    await client.close();
  }
});

test("Kitesurf CSS runs Veriss through the Worker and the static batch", async () => {
  const { client, transport, quickAction } = fixture();
  await client.connect(transport);
  try {
    const source = "https://example.com/";
    const css = await client.callTool({ name: "check_css", arguments: { source, viewport: "375x700" } });
    const report = css.structuredContent as {
      engine: string;
      static: { status: string };
      findings: { sheet: string; line: number; message: string }[];
    };
    assert.equal(css.isError, false);
    assert.equal(report.engine, "veriss");
    assert.equal(report.static.status, "unknown");
    assert.ok(
      report.findings.some((f) => f.sheet === "style[1]" && f.line === 1 && f.message.includes("W_CSS_COLOR_INVALID")),
    );

    const batch = await client.callTool({ name: "check_static", arguments: { source, checks: ["check_css"] } });
    const grouped = batch.structuredContent as { reports: { check_css: { findings: unknown } } };
    assert.deepEqual(grouped.reports.check_css.findings, report.findings);
    assert.equal(quickAction.mock.calls.length, 2);

    const uncovered = await client.callTool({
      name: "check_css",
      arguments: { source: "https://example.com/missing-sheet" },
    });
    assert.equal(uncovered.isError, true);
    assert.match(JSON.stringify(uncovered.structuredContent), /not-judged.*cdn.example.org/);
  } finally {
    await client.close();
  }
});

test("Veriss preserves link media and source lines while fetching only same-origin CSS", async () => {
  const { client, transport } = fixture();
  const download = vi.fn(
    async (_url: URL, _init: RequestInit) =>
      new Response("/* authored CSS */\np { color: #abcde; }", {
        headers: { "content-type": "text/css; charset=utf-8" },
      }),
  );
  vi.stubGlobal("fetch", download);
  await client.connect(transport);
  try {
    const linked = await client.callTool({ name: "check_css", arguments: { source: "https://example.com/linked" } });
    const report = linked.structuredContent as { findings: { sheet: string; line: number; message: string }[] };
    assert.ok(
      report.findings.some(
        (finding) =>
          finding.sheet === "https://example.com/layout.css" &&
          finding.line === 2 &&
          finding.message.includes("W_CSS_COLOR_INVALID"),
      ),
    );
    assert.equal(download.mock.calls.length, 1);
    assert.equal(download.mock.calls[0]?.[0].href, "https://example.com/layout.css");
    assert.equal(download.mock.calls[0]?.[1].redirect, "error");

    const foreign = await client.callTool({ name: "check_css", arguments: { source: "https://example.com/foreign" } });
    assert.equal(foreign.isError, true);
    assert.match(JSON.stringify(foreign.structuredContent), /outside the configured HTTPS origin/);
    assert.equal(download.mock.calls.length, 1);
  } finally {
    vi.unstubAllGlobals();
    await client.close();
  }
});

test("a configured resource origin supplies Veriss CSS without becoming an MCP inspection target", async () => {
  const { client, transport, quickAction } = fixture({
    VLMKIT_ALLOWED_ORIGINS: "https://example.com",
    VLMKIT_ALLOWED_RESOURCE_ORIGINS: "https://cdn.example.org",
  });
  const download = vi.fn(
    async (_url: URL) =>
      new Response("p { color: #abcde; }", {
        headers: { "content-type": "text/css" },
      }),
  );
  vi.stubGlobal("fetch", download);
  await client.connect(transport);
  try {
    const checked = await client.callTool({ name: "check_css", arguments: { source: "https://example.com/foreign" } });
    assert.match(JSON.stringify(checked.structuredContent), /W_CSS_COLOR_INVALID/);
    assert.deepEqual(
      download.mock.calls.map(([url]) => url.href),
      ["https://cdn.example.org/layout.css"],
    );
    const [, options] = quickAction.mock.calls[0]!;
    assert.deepEqual((options as { allowRequestPattern?: string[] }).allowRequestPattern, [
      "^https://example\\.com/",
      "^https://cdn\\.example\\.org/",
    ]);

    const direct = await client.callTool({
      name: "inspect_elements",
      arguments: { url: "https://cdn.example.org/", selectors: ["body"] },
    });
    assert.equal(direct.isError, true);
    assert.match(JSON.stringify(direct.content), /VLMKIT_ALLOWED_ORIGINS/);
    assert.equal(quickAction.mock.calls.length, 1);
  } finally {
    vi.unstubAllGlobals();
    await client.close();
  }
});
