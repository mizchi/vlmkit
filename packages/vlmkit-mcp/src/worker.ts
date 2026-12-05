import { timingSafeEqual } from "node:crypto";
import { verifyA11yTree } from "@mizchi/vlmkit-core/a11y-semantic.ts";
import { decodePngBuffer } from "@mizchi/vlmkit-core/png-decode.ts";
import { measureChangeMagnitude } from "@mizchi/vlmkit-core/png-utils.ts";
import type { A11yNode } from "@mizchi/vlmkit-core/types.ts";
import { VLMKIT_VERSION } from "@mizchi/vlmkit-core/version.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { analyzeCopy } from "@mizchi/vlmkit-judge/copy.ts";
import { evaluateLayoutRule } from "@mizchi/vlmkit-markup/inspect/layout-contract-rules.ts";
import { DEFAULT_FLOW_VIEWPORT, flowHeadline, summarizeFlow } from "@mizchi/vlmkit-markup/inspect/flow-steps.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { registerKitesurfCompatibility, type MeasurementOptions } from "./kitesurf-compat.ts";
import { registerKitesurfStaticTools } from "./kitesurf-static.ts";
import { registerKitesurfWidthTools } from "./kitesurf-widths.ts";
import { registerKitesurfTouch } from "./kitesurf-touch.ts";
import { registerKitesurfArtifacts } from "./kitesurf-artifacts.ts";
import { registerKitesurfDom } from "./kitesurf-dom.ts";
import { registerKitesurfInspection } from "./kitesurf-inspection.ts";
import { registerKitesurfInteractions } from "./kitesurf-interactions.ts";
import { registerKitesurfMobile } from "./kitesurf-mobile.ts";
import { parseWorkerOrigins } from "./worker-origins.ts";
import { flowAssertionSchema, flowSchema, withFlowViewport } from "./flow-input.ts";
import {
  inspectKitesurfPage,
  kitesurfFlowScript,
  kitesurfFocusScript,
  kitesurfScrollScript,
  kitesurfKey,
  runKitesurfFlow,
  runKitesurfFocus,
  runKitesurfScroll,
  type InspectKitesurfPage,
  type KitesurfCdp,
} from "./kitesurf-flow.ts";
import { analyzeScrollBehavior } from "@mizchi/vlmkit-markup/inspect/scroll-behavior-measurement.ts";
import { KITESURF_RUN_TIMEOUT_MS, withKitesurfCdp, type KitesurfCredentials } from "./kitesurf-cdp.ts";
import {
  analyzeFocusOrderSteps,
  focusFindingSeverity,
  FOCUS_ORDER_MAX_STEPS,
  FOCUS_ORDER_VIEWPORT,
} from "@mizchi/vlmkit-markup/a11y-focus-order-measurement.ts";
import { flowToolResult } from "./tool-result.ts";
import { runFocusOrderPolicy } from "@mizchi/vlmkit-markup/focus-order-policy.ts";
import { callWorkerMarkupCore } from "./worker-markup-core.ts";

interface Viewport {
  width: number;
  height: number;
}

interface PageOptions {
  browser: "kitesurf";
  url: string;
  viewport: Viewport;
  allowRequestPattern: string[];
  gotoOptions: { waitUntil: "load" | "domcontentloaded" | "networkidle0"; timeout: number };
}

interface Env {
  BROWSER: {
    script(code: string, options: { browser: "kitesurf"; timeout: number }): Promise<Response>;
    quickAction(action: "screenshot", options: PageOptions & { screenshotOptions: { type: "png" } }): Promise<Response>;
    quickAction(action: "scrape", options: PageOptions & { elements: { selector: string }[] }): Promise<Response>;
    quickAction(action: "content", options: PageOptions & { addScriptTag: { content: string }[] }): Promise<Response>;
    quickAction(
      action: "accessibilityTree",
      options: PageOptions & { interestingOnly: false; root?: string },
    ): Promise<Response>;
  };
  VLMKIT_MCP_TOKEN: string;
  VLMKIT_ALLOWED_ORIGIN?: string;
  VLMKIT_ALLOWED_ORIGINS?: string;
  VLMKIT_ALLOWED_RESOURCE_ORIGINS?: string;
  VLMKIT_KITESURF_TRANSPORT?: string;
  VLMKIT_BROWSER_RUN_ACCOUNT_ID?: string;
  VLMKIT_BROWSER_RUN_TOKEN?: string;
}

type RenderEnv = Pick<Env, "BROWSER"> & {
  allowedOrigins: ReadonlySet<string>;
  resourceOrigins: ReadonlySet<string>;
  flowConnection?: { credentials: KitesurfCredentials; signal: AbortSignal };
};

const viewportSchema = z
  .object({ width: z.number().int().min(128).max(1280), height: z.number().int().min(128).max(1080) })
  .default({ width: 800, height: 600 });
const urlSchema = z.url().max(2048);
const selectorSchema = z.string().trim().min(1).max(256);
const copyLinesSchema = z.array(z.string().trim().min(1).max(512)).max(16).default([]);
const boxSchema = z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() });
const rectSchema = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const scrollBehaviorSchema = z.object({
  pageScrolled: z.number(),
  stickyFixed: z.array(
    z.object({
      selector: z.string(),
      position: z.enum(["sticky", "fixed"]),
      stickyTopPx: z.number().nullable(),
      before: rectSchema,
      after: rectSchema,
      documentTop: z.number(),
    }),
  ),
  snaps: z.array(
    z.object({
      selector: z.string(),
      axis: z.enum(["x", "y"]),
      strictness: z.string(),
      settledOffset: z.number(),
      candidateOffsets: z.array(z.number()),
      maxOffset: z.number(),
      childCount: z.number(),
    }),
  ),
});
const matchesSchema = z.array(
  z.object({ selector: selectorSchema, results: z.array(boxSchema.extend({ text: z.string() })) }),
);
const scrapeResponseSchema = z.union([z.object({ success: z.literal(true), result: matchesSchema }), matchesSchema]);
const contentResponseSchema = z.object({
  success: z.literal(true),
  result: z.string(),
  meta: z.object({ status: z.number().int().optional() }).optional(),
});
const flowStepsSchema = z.array(
  z.object({
    index: z.number().int().nonnegative(),
    label: z.string(),
    action: z.string(),
    actionError: z.string().optional(),
    observationError: z.string().optional(),
    focused: z.string().nullable().optional(),
    boxes: z.array(z.object({ selector: z.string(), rect: rectSchema.nullable() })).optional(),
    screenshot: z.string().optional(),
    assertions: z.array(
      z.object({
        assert: flowAssertionSchema,
        passed: z.boolean(),
        actual: z.string(),
      }),
    ),
    passed: z.boolean(),
  }),
);
const focusStepsSchema = z.array(
  z.object({
    tabIndex: z.number().int().nonnegative(),
    path: z.string(),
    tag: z.string(),
    text: z.string(),
    bbox: rectSchema,
    tabindexAttr: z.string().nullable(),
    pinned: z.boolean().optional(),
  }),
);
const a11yNodeSchema: z.ZodType<A11yNode> = z.lazy(() =>
  z.object({
    role: z
      .string()
      .trim()
      .min(1)
      .toLowerCase()
      .transform((role) => (role === "image" ? "img" : role)),
    name: z.string().trim().default(""),
    children: z.array(a11yNodeSchema).optional(),
  }),
);
const a11yResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({ accessibilityTree: a11yNodeSchema.nullable() }),
  meta: z.object({ status: z.number().int().optional() }).optional(),
});
const boxRuleSchema = z.object({
  selector: selectorSchema,
  count: z.number().int().positive().optional(),
  width: z.number().nonnegative().optional(),
  tolerance: z.number().nonnegative().optional(),
  minWidth: z.number().nonnegative().optional(),
  maxWidth: z.number().nonnegative().optional(),
  minHeight: z.number().nonnegative().optional(),
  perRow: z.number().int().positive().optional(),
  fullWidth: z.literal(true).optional(),
  above: selectorSchema.optional(),
});

function checkedUrl(value: string, origins: ReadonlySet<string>): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || !origins.has(url.origin) || url.username || url.password) {
    throw new Error("URL must use HTTPS on VLMKIT_ALLOWED_ORIGINS without credentials");
  }
  return url.href;
}

type NavigationOptions = Pick<MeasurementOptions, "waitUntil" | "timeout">;

async function browserFailure(response: Response, message: string) {
  const body: unknown = await response.json().catch(() => null);
  const parsed = z
    .object({
      message: z.string().optional(),
      error: z.string().optional(),
      errors: z.array(z.object({ message: z.string() })).optional(),
    })
    .safeParse(body);
  const detail = parsed.success
    ? (parsed.data.errors?.[0]?.message ?? parsed.data.message ?? parsed.data.error)
    : undefined;
  return new Error(`${message} (HTTP ${response.status})${detail ? `: ${detail.slice(0, 500)}` : ""}`);
}

function pageOptions(env: RenderEnv, url: string, viewport: Viewport, navigation?: NavigationOptions): PageOptions {
  const origins = new Set([new URL(url).origin, ...env.resourceOrigins]);
  return {
    browser: "kitesurf",
    url,
    // Hosted Kitesurf uses scale 1 and rejects an explicit deviceScaleFactor.
    viewport,
    allowRequestPattern: [...origins].map((origin) => `^${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`),
    gotoOptions: {
      waitUntil: navigation?.waitUntil === "networkidle" ? "networkidle0" : (navigation?.waitUntil ?? "load"),
      timeout: navigation?.timeout ?? 15_000,
    },
  };
}

async function screenshot(
  env: RenderEnv,
  url: string,
  viewport: Viewport,
  navigation?: NavigationOptions,
): Promise<Buffer> {
  const response = await env.BROWSER.quickAction("screenshot", {
    ...pageOptions(env, url, viewport, navigation),
    screenshotOptions: { type: "png" },
  });
  if (!response.ok) throw await browserFailure(response, "Kitesurf screenshot failed");
  if (response.headers.get("content-type")?.split(";")[0] !== "image/png") {
    await response.body?.cancel();
    throw new Error(`Kitesurf did not return a PNG (HTTP ${response.status})`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function scrape(env: RenderEnv, value: string, viewport: Viewport, selectors: string[]) {
  const url = checkedUrl(value, env.allowedOrigins);
  const unique = [...new Set(selectors)];
  const response = await env.BROWSER.quickAction("scrape", {
    ...pageOptions(env, url, viewport),
    elements: unique.map((selector) => ({ selector })),
  });
  if (!response.ok) throw await browserFailure(response, "Kitesurf element inspection failed");
  const parsed = scrapeResponseSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("Kitesurf returned an invalid element inspection response");
  const groups = Array.isArray(parsed.data) ? parsed.data : parsed.data.result;
  const bySelector = new Map(groups.map(({ selector, results }) => [selector, results]));
  if (
    bySelector.size !== groups.length ||
    bySelector.size !== unique.length ||
    unique.some((selector) => !bySelector.has(selector))
  ) {
    throw new Error("Kitesurf returned incomplete or duplicate selector measurements");
  }
  return bySelector;
}

async function measurePage(env: RenderEnv, { source, viewport, expression, waitUntil, timeout }: MeasurementOptions) {
  const url = checkedUrl(source, env.allowedOrigins);
  const id = `vlmkit-${crypto.randomUUID()}`;
  const script = `(() => {
    const output = JSON.stringify({ url: location.href, data: ${expression} });
    const node = document.createElement("script");
    node.id = ${JSON.stringify(id)};
    node.type = "application/json";
    node.textContent = output.replaceAll("<", ${JSON.stringify("\\u003c")});
    document.body.appendChild(node);
  })()`;
  // Browser Run /scrape misses injected DOM in cloudflare/developer-platform#194.
  const response = await env.BROWSER.quickAction("content", {
    ...pageOptions(env, url, viewport, { waitUntil: waitUntil ?? "networkidle", timeout: timeout ?? 30_000 }),
    addScriptTag: [{ content: script }],
  });
  if (!response.ok) throw await browserFailure(response, "Kitesurf page measurement failed");

  let html: string;
  if (response.headers.get("content-type")?.startsWith("application/json")) {
    const parsed = contentResponseSchema.safeParse(await response.json());
    if (!parsed.success) throw new Error("Kitesurf returned an invalid page content response");
    const status = parsed.data.meta?.status;
    if (status !== undefined && status >= 400) throw new Error(`Kitesurf could not load the page (HTTP ${status})`);
    html = parsed.data.result;
  } else {
    html = await response.text();
  }
  const marker = `<script id="${id}" type="application/json">`;
  const start = html.indexOf(marker);
  const end = html.indexOf("</script>", start + marker.length);
  if (start === -1 || end === -1) throw new Error("Kitesurf did not return the in-page measurement");
  const measured = z
    .object({ url: z.url(), data: z.unknown() })
    .parse(JSON.parse(html.slice(start + marker.length, end)));
  checkedUrl(measured.url, new Set([new URL(url).origin]));
  return measured;
}

async function accessibilityTree(env: RenderEnv, value: string, viewport: Viewport, root?: string): Promise<A11yNode> {
  const url = checkedUrl(value, env.allowedOrigins);
  const response = await env.BROWSER.quickAction("accessibilityTree", {
    ...pageOptions(env, url, viewport),
    interestingOnly: false,
    ...(root === undefined ? {} : { root }),
  });
  if (!response.ok) throw await browserFailure(response, "Kitesurf accessibility tree request failed");
  const parsed = a11yResponseSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("Kitesurf returned an invalid accessibility tree response");
  const status = parsed.data.meta?.status;
  if (status !== undefined && status >= 400) throw new Error(`Kitesurf could not load the page (HTTP ${status})`);
  const tree = parsed.data.result.accessibilityTree;
  if (tree === null) throw new Error("Kitesurf returned no accessibility tree for the requested root");
  return tree;
}

async function readKitesurfPage<T>(
  env: RenderEnv,
  source: string,
  url: string,
  program: { script: () => string; run: (cdp: KitesurfCdp) => Promise<unknown> },
  steps: z.ZodType<T>,
  failure: string,
) {
  const resultSchema = z.object({ url: z.url(), steps, interruption: z.string().optional() });
  let result: z.infer<typeof resultSchema>;
  if (env.flowConnection) {
    const { credentials, signal } = env.flowConnection;
    result = resultSchema.parse(await withKitesurfCdp(credentials, signal, program.run));
  } else {
    const response = await env.BROWSER.script(program.script(), {
      browser: "kitesurf",
      timeout: KITESURF_RUN_TIMEOUT_MS,
    });
    if (!response.ok) throw await browserFailure(response, failure);
    ({ result } = z.object({ success: z.literal(true), result: resultSchema }).parse(await response.json()));
  }
  checkedUrl(result.url, new Set([new URL(url).origin]));
  return { ...result, redirected: describeRedirect(source, result.url) ?? undefined };
}

function structuredResult(report: Record<string, unknown>, isError = false) {
  return { content: [{ type: "text" as const, text: JSON.stringify(report) }], structuredContent: report, isError };
}

function createRemoteServer(env: RenderEnv): McpServer {
  const server = new McpServer({ name: "vlmkit", version: VLMKIT_VERSION });
  server.registerTool(
    "capture_screenshot",
    {
      description: "Capture a PNG of a page on the configured origin using Kitesurf at a fixed viewport.",
      inputSchema: { url: urlSchema, viewport: viewportSchema },
    },
    async ({ url, viewport }) => {
      const png = await screenshot(env, checkedUrl(url, env.allowedOrigins), viewport);
      return { content: [{ type: "image", mimeType: "image/png", data: png.toString("base64") }] };
    },
  );
  server.registerTool(
    "compare_screenshots",
    {
      description:
        "Capture two pages on configured HTTPS origins with Kitesurf and measure exact RGB changes at the same viewport.",
      inputSchema: { baseline: urlSchema, current: urlSchema, viewport: viewportSchema },
    },
    async ({ baseline, current, viewport }) => {
      const urls = [checkedUrl(baseline, env.allowedOrigins), checkedUrl(current, env.allowedOrigins)];
      const [before, after] = await Promise.all(
        urls.map(async (url) => decodePngBuffer(await screenshot(env, url, viewport))),
      );
      if (before.width !== after.width || before.height !== after.height) {
        throw new Error("Kitesurf returned different image dimensions for the same viewport");
      }
      const report = {
        browser: "kitesurf",
        width: before.width,
        height: before.height,
        ...measureChangeMagnitude(before, after),
      };
      return structuredResult(report);
    },
  );
  server.registerTool(
    "inspect_elements",
    {
      description:
        "Read the inner text and bounding boxes of CSS selector matches rendered by Kitesurf at a fixed viewport.",
      inputSchema: { url: urlSchema, viewport: viewportSchema, selectors: z.array(selectorSchema).min(1).max(16) },
    },
    async ({ url, viewport, selectors }) => {
      const matches = await scrape(env, url, viewport, selectors);
      const elements = [...matches].map(([selector, results]) => ({
        selector,
        count: results.length,
        matches: results.slice(0, 20).map(({ text, ...box }) => ({ ...box, text: text.slice(0, 512) })),
      }));
      return structuredResult({ browser: "kitesurf", viewport, elements });
    },
  );
  server.registerTool(
    "check_box_layout",
    {
      description:
        "Verify layout rules for nonzero Kitesurf element boxes, including count, width, height, columns and vertical order, at a fixed viewport.",
      inputSchema: { url: urlSchema, viewport: viewportSchema, rules: z.array(boxRuleSchema).min(1).max(16) },
    },
    async ({ url, viewport, rules }) => {
      const selectors = rules.flatMap((rule) => (rule.above ? [rule.selector, rule.above] : [rule.selector]));
      const matches = await scrape(env, url, viewport, selectors);
      const boxes = new Map(
        [...matches].map(([selector, results]) => [
          selector,
          results.filter(({ width, height }) => width > 0 && height > 0),
        ]),
      );
      const results = rules.map((rule) =>
        evaluateLayoutRule(
          { ...rule, at: viewport.width },
          {
            viewport: viewport.width,
            rects: boxes.get(rule.selector)!,
            aboveRects: rule.above ? boxes.get(rule.above) : undefined,
          },
        ),
      );
      const passed = results.filter((result) => result.passed).length;
      const done = passed === results.length;
      return structuredResult({ browser: "kitesurf", viewport, results, passed, total: results.length, done }, !done);
    },
  );
  server.registerTool(
    "check_element_copy",
    {
      description:
        "Check required, forbidden and placeholder text in one element's Kitesurf innerText. Matching is case-sensitive with normalized whitespace.",
      inputSchema: {
        url: urlSchema,
        viewport: viewportSchema,
        selector: selectorSchema.default("body"),
        required: copyLinesSchema,
        forbidden: copyLinesSchema,
      },
    },
    async ({ url, viewport, selector, required, forbidden }) => {
      const matches = (await scrape(env, url, viewport, [selector])).get(selector)!;
      if (matches.length !== 1)
        throw new Error(`Copy selector must match exactly one element (matched ${matches.length})`);
      const report = analyzeCopy({
        source: url,
        pageText: matches[0]!.text,
        manifestLines: required,
        forbiddenLines: forbidden,
      });
      const done = report.issues.length === 0;
      return structuredResult(
        {
          browser: "kitesurf",
          viewport,
          selector,
          done,
          missingLines: report.missingLines,
          forbiddenFound: report.forbiddenLines.map(({ line }) => line),
          placeholders: report.placeholders,
        },
        !done,
      );
    },
  );
  server.registerTool(
    "check_accessible_names",
    {
      description: "Find unnamed interactive controls and images in the accessibility tree produced by Kitesurf.",
      inputSchema: { url: urlSchema, viewport: viewportSchema, root: selectorSchema.optional() },
    },
    async ({ url, viewport, root }) => {
      const issues = verifyA11yTree(await accessibilityTree(env, url, viewport, root));
      const done = issues.length === 0;
      return structuredResult(
        { browser: "kitesurf", viewport, ...(root === undefined ? {} : { root }), done, issues },
        !done,
      );
    },
  );
  const measure = (options: MeasurementOptions) => measurePage(env, options);
  const connection = env.flowConnection;
  const inspect: InspectKitesurfPage | undefined =
    connection &&
    ((options, run, beforeLoad) => {
      const source = checkedUrl(options.source, env.allowedOrigins);
      const signal = options.timeout
        ? AbortSignal.any([connection.signal, AbortSignal.timeout(options.timeout)])
        : connection.signal;
      return withKitesurfCdp(connection.credentials, signal, (cdp) =>
        inspectKitesurfPage(
          cdp,
          { source, viewport: options.viewport, resourceOrigins: [...env.resourceOrigins], mobile: options.mobile },
          run,
          beforeLoad,
        ),
      );
    });
  registerKitesurfCompatibility(server, measure);
  server.registerTool(
    "verify_flow",
    {
      description:
        "Run click, press, fill, type, focus, hover, scroll or wait actions in one Kitesurf page. Set viewport beside flow. Use value assertions for form values and scroll assertions for absolute scroll positions. Reports the viewport and focused selector. Set step.observe.boxes and/or step.observe.screenshot to collect state after that action. Stops on failure.",
      inputSchema: {
        source: urlSchema,
        flow: flowSchema,
        viewport: viewportSchema
          .unwrap()
          .optional()
          .describe("Page size in CSS pixels. Also accepted as flow.viewport."),
      },
    },
    async ({ source, flow: inputFlow, viewport: inputViewport }) => {
      const flow = withFlowViewport(inputFlow, inputViewport);
      const url = checkedUrl(source, env.allowedOrigins);
      const viewport = viewportSchema.parse(flow.viewport ?? DEFAULT_FLOW_VIEWPORT);
      z.array(z.unknown()).min(1).max(32).parse(flow.steps);
      for (const { do: action } of flow.steps) {
        if (action.action === "press") kitesurfKey(action.key);
        if (action.action === "wait") z.number().int().min(0).max(5000).parse(action.ms);
      }
      const page = { source: url, viewport, resourceOrigins: [...env.resourceOrigins] };
      const { steps, redirected, interruption } = await readKitesurfPage(
        env,
        source,
        url,
        { script: () => kitesurfFlowScript(page, flow), run: (cdp) => runKitesurfFlow(cdp, page, flow) },
        flowStepsSchema,
        "Kitesurf flow failed",
      );
      const report = {
        ...summarizeFlow(source, flow, steps, redirected),
        ...(interruption ? { interruption, done: false } : {}),
      };
      const result = flowToolResult(`verify_flow: ${flowHeadline(report)}`, report);
      return {
        structuredContent: result.structured,
        content: result.content,
        isError: result.failed,
      };
    },
  );
  server.registerTool(
    "check_a11y_focus",
    {
      description: "Use Tab to walk through the focus order and report traps and visual order changes.",
      inputSchema: {
        source: urlSchema,
        viewport: viewportSchema.unwrap().default(FOCUS_ORDER_VIEWPORT),
        maxSteps: z.number().int().min(1).max(128).default(FOCUS_ORDER_MAX_STEPS),
      },
    },
    async ({ source, viewport, maxSteps }) => {
      const url = checkedUrl(source, env.allowedOrigins);
      const page = { source: url, viewport, resourceOrigins: [...env.resourceOrigins] };
      const { steps, redirected, interruption } = await readKitesurfPage(
        env,
        source,
        url,
        { script: () => kitesurfFocusScript(page, maxSteps), run: (cdp) => runKitesurfFocus(cdp, page, maxSteps) },
        focusStepsSchema,
        "Kitesurf focus check failed",
      );
      const findings = analyzeFocusOrderSteps(steps, (input) => runFocusOrderPolicy(input, callWorkerMarkupCore));
      return structuredResult(
        {
          source,
          viewport,
          steps,
          findings,
          ...(redirected ? { redirected } : {}),
          ...(interruption ? { verdict: "not-judged", interruption } : {}),
        },
        Boolean(redirected || interruption) || findings.some((finding) => focusFindingSeverity(finding) === "suspect"),
      );
    },
  );
  server.registerTool(
    "check_scroll",
    {
      description: "Scroll the page and verify fixed and engaged sticky positions and mandatory snap alignment.",
      inputSchema: {
        source: urlSchema,
        viewport: viewportSchema.unwrap().default({ width: 1280, height: 720 }),
        maxElements: z.number().int().min(1).max(20).default(20),
        tolerance: z.number().nonnegative().optional(),
        snapTolerance: z.number().nonnegative().optional(),
      },
    },
    async ({ source, viewport, maxElements, tolerance, snapTolerance }) => {
      const url = checkedUrl(source, env.allowedOrigins);
      const page = { source: url, viewport, resourceOrigins: [...env.resourceOrigins] };
      const {
        steps: [measurement],
        redirected,
      } = await readKitesurfPage(
        env,
        source,
        url,
        {
          script: () => kitesurfScrollScript(page, maxElements),
          run: (cdp) => runKitesurfScroll(cdp, page, maxElements),
        },
        z.tuple([scrollBehaviorSchema]),
        "Kitesurf scroll check failed",
      );
      const report = analyzeScrollBehavior({ source, ...measurement }, { tolerance, snapTolerance });
      if (redirected)
        report.issues.unshift({ kind: "redirected", severity: "suspect", selector: "", message: redirected });
      return structuredResult(
        { ...report, viewport },
        report.issues.some((issue) => issue.severity === "suspect"),
      );
    },
  );
  registerKitesurfStaticTools(
    server,
    measure,
    env.resourceOrigins,
    ({ source, viewport, waitUntil, timeout }) =>
      screenshot(env, checkedUrl(source, env.allowedOrigins), viewport, {
        waitUntil: waitUntil ?? "networkidle",
        timeout: timeout ?? 30_000,
      }),
    inspect,
  );
  registerKitesurfWidthTools(server, measure, env.resourceOrigins, inspect);
  if (inspect) {
    registerKitesurfInspection(server, inspect);
    registerKitesurfInteractions(server, inspect);
    registerKitesurfMobile(server, inspect);
  }
  registerKitesurfTouch(server, measure);
  registerKitesurfArtifacts(
    server,
    (url) => checkedUrl(url, env.allowedOrigins),
    (url, viewport) => screenshot(env, url, viewport),
  );
  registerKitesurfDom(server, measure);
  return server;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/mcp") return new Response(null, { status: 404 });
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== url.origin) return new Response(null, { status: 403 });
    if (!env.VLMKIT_MCP_TOKEN) return new Response(null, { status: 503 });
    const given = Buffer.from(request.headers.get("authorization") ?? "");
    const expected = Buffer.from(`Bearer ${env.VLMKIT_MCP_TOKEN}`);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
    }
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });

    let renderEnv: RenderEnv;
    try {
      renderEnv = {
        BROWSER: env.BROWSER,
        allowedOrigins: parseWorkerOrigins(env.VLMKIT_ALLOWED_ORIGINS ?? env.VLMKIT_ALLOWED_ORIGIN),
        resourceOrigins: parseWorkerOrigins(env.VLMKIT_ALLOWED_RESOURCE_ORIGINS, "VLMKIT_ALLOWED_RESOURCE_ORIGINS"),
        ...(env.VLMKIT_KITESURF_TRANSPORT === "websocket" && {
          flowConnection: {
            credentials: {
              accountId: env.VLMKIT_BROWSER_RUN_ACCOUNT_ID ?? "",
              token: env.VLMKIT_BROWSER_RUN_TOKEN ?? "",
            },
            signal: request.signal,
          },
        }),
      };
    } catch {
      return new Response(null, { status: 503 });
    }
    const server = createRemoteServer(renderEnv);
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
      maxRequestBodySize: 16 * 1024,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      await server.close();
    }
  },
};
