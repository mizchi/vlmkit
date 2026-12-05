import { FOCUS_ORDER_STATIC_STYLES } from "@mizchi/vlmkit-markup/a11y-focus-order-measurement.ts";
import { collectHandlerSurfaceScript, handlerPatchScript } from "@mizchi/vlmkit-markup/inspect/handler-measurement.ts";
import {
  DETECT_THEME_STRATEGY,
  measureThemePixelDelta,
  THEME_INERT_DELTA,
} from "@mizchi/vlmkit-markup/style/theme-measurement.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { decodePngBuffer } from "@mizchi/vlmkit-core/png-decode.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  captureKitesurfViewport,
  waitForKitesurfLoad,
  type InspectKitesurfPage,
  type KitesurfPage,
} from "./kitesurf-flow.ts";
import { pageFields, reply } from "./kitesurf-static.ts";
import { inspectMotionPreference } from "./kitesurf-motion-preference.ts";

const inspectionFields = { source: pageFields.source, viewport: pageFields.viewport, timeout: pageFields.timeout };
const AX_HINTS = new Set(["checked", "disabled", "expanded", "focusable", "focused", "level", "required", "selected"]);
const axValue = z.object({ value: z.union([z.string(), z.number(), z.boolean()]).optional() });
const axTree = z.object({
  nodes: z.array(
    z.object({
      nodeId: z.string(),
      parentId: z.string().optional(),
      ignored: z.boolean(),
      role: axValue.optional(),
      name: axValue.optional(),
      properties: z.array(z.object({ name: z.string(), value: axValue })).optional(),
    }),
  ),
});
const themeDetection = z.object({
  strategy: z.enum(["media", "class", "attribute", "none"]),
  darkSelector: z.string().optional(),
  mediaRules: z.number(),
  unreadableSheets: z.number(),
});
const handlerSurface = z.object({
  elements: z.array(
    z.object({
      path: z.string(),
      text: z.string(),
      types: z.record(z.string(), z.number()),
      visible: z.boolean(),
    }),
  ),
  globals: z.record(z.string(), z.number()),
  total: z.number(),
  controls: z.number(),
  initialized: z.boolean(),
  truncated: z.boolean(),
});

function setThemeRoot(darkSelector: string, dark: boolean) {
  const root = document.documentElement;
  const equal = darkSelector.indexOf("=");
  if (equal === -1) {
    root.classList.toggle(darkSelector, dark);
  } else {
    const name = darkSelector.slice(0, equal);
    const value = darkSelector.slice(equal + 1);
    if (dark) root.setAttribute(name, value);
    else if (root.getAttribute(name) === value) root.setAttribute(name, "light");
  }
}

async function renderTheme(page: KitesurfPage, scheme: "light" | "dark", darkSelector?: string) {
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
  if (darkSelector)
    await page.evaluate(`(${setThemeRoot.toString()})(${JSON.stringify(darkSelector)}, ${scheme === "dark"})`);
  const matches = await page.evaluate<boolean>(
    `new Promise(resolve => requestAnimationFrame(() => resolve(matchMedia("(prefers-color-scheme: ${scheme})").matches)))`,
    true,
  );
  return { matches, png: await captureKitesurfViewport(page) };
}

function animationSamples(selector: string | undefined, maxAnimations: number) {
  const root = selector ? document.querySelector(selector) : document;
  if (!root) throw new Error(`Animation selector matched no element: ${selector}`);
  const animations = root instanceof Element ? root.getAnimations({ subtree: true }) : root.getAnimations();
  const skipped = { unsupported: 0, overLimit: 0, samplingErrors: 0 };
  let sampleError: string | undefined;
  const measured = [];
  for (const animation of animations) {
    const effect = animation.effect;
    if (!(effect instanceof KeyframeEffect) || !effect.target || animation.timeline !== document.timeline) {
      skipped.unsupported++;
      continue;
    }
    const { delay = 0, activeDuration } = effect.getComputedTiming();
    if (typeof activeDuration !== "number" || !Number.isFinite(activeDuration) || activeDuration <= 0) {
      skipped.unsupported++;
      continue;
    }
    if (measured.length + skipped.samplingErrors >= maxAnimations) {
      skipped.overLimit++;
      continue;
    }
    const target = effect.target;
    try {
      const originalTime = animation.currentTime;
      animation.pause();
      const samples = [];
      try {
        for (const progress of [0.1, 0.5, 0.9]) {
          const timeMs = delay + activeDuration * progress;
          animation.currentTime = timeMs;
          const style = getComputedStyle(target, effect.pseudoElement ?? undefined);
          const { x, y, width, height } = target.getBoundingClientRect();
          samples.push({ progress, timeMs, opacity: style.opacity, transform: style.transform, x, y, width, height });
        }
      } finally {
        if (originalTime !== null) animation.currentTime = originalTime;
      }
      measured.push({
        target: { tag: target.localName, id: target.id.slice(0, 200), pseudoElement: effect.pseudoElement },
        name: (
          ("animationName" in animation && typeof animation.animationName === "string" && animation.animationName) ||
          ("transitionProperty" in animation &&
            typeof animation.transitionProperty === "string" &&
            animation.transitionProperty) ||
          animation.id ||
          ""
        ).slice(0, 200),
        activeDuration,
        samples,
      });
    } catch (error) {
      skipped.samplingErrors++;
      sampleError ??= String(error).slice(0, 500);
    }
  }
  return { discovered: animations.length, skipped, animations: measured, ...(sampleError ? { sampleError } : {}) };
}

function withPngs(result: ReturnType<typeof reply>, ...pngs: string[]) {
  for (const png of pngs) result.content.push({ type: "image", mimeType: "image/png", data: png });
  return result;
}

export function registerKitesurfInspection(server: McpServer, inspect: InspectKitesurfPage): void {
  server.registerTool(
    "check_theme",
    {
      description: "Compare light and dark viewport screenshots using the CLI theme detector and pixel-delta metric.",
      inputSchema: z.strictObject({
        ...inspectionFields,
        darkSelector: z
          .string()
          .max(120)
          .regex(/^[\w-]+(?:=[\w-]+)?$/)
          .optional()
          .describe("Dark root class name or attribute=value, such as data-theme=dark."),
        screenshot: z.boolean().default(false),
      }),
    },
    async ({ darkSelector, screenshot, ...options }) => {
      const { url, data } = await inspect(options, async (page) => {
        const detected = themeDetection.parse(await page.evaluate(DETECT_THEME_STRATEGY));
        const strategy = darkSelector
          ? { ...detected, darkSelector, strategy: darkSelector.includes("=") ? "attribute" : "class" }
          : detected;
        await page.evaluate(`(() => {
          const style = document.createElement("style");
          style.textContent = ${JSON.stringify(FOCUS_ORDER_STATIC_STYLES)};
          document.head.append(style);
        })()`);
        const light = await renderTheme(page, "light", strategy.darkSelector);
        const dark = await renderTheme(page, "dark", strategy.darkSelector);
        return { strategy, light, dark };
      });
      const { source, viewport } = options;
      const { light, dark, strategy } = data;
      const lightImage = decodePngBuffer(Buffer.from(light.png, "base64"));
      const darkImage = decodePngBuffer(Buffer.from(dark.png, "base64"));
      const themePixelDelta = measureThemePixelDelta(lightImage, darkImage);
      const redirected = describeRedirect(source, url);
      const mediaApplied = light.matches && dark.matches;
      const expectedSize = [lightImage, darkImage].every(
        (image) => image.width === viewport.width && image.height === viewport.height,
      );
      const reason =
        redirected ??
        (!expectedSize ? "Screenshot dimensions differ from the requested viewport" : undefined) ??
        (!mediaApplied && !strategy.darkSelector ? "Kitesurf did not apply the requested color schemes" : undefined) ??
        (strategy.strategy === "none" && themePixelDelta < THEME_INERT_DELTA
          ? "No dark strategy was observed"
          : undefined);
      const verdict = reason ? "not-judged" : themePixelDelta < THEME_INERT_DELTA ? "inert" : "changed";
      const report = {
        source,
        url,
        viewport,
        coverage: "viewport-pixels",
        verdict,
        themePixelDelta,
        themeStrategy: strategy,
        mediaApplied,
        ...(reason ? { reason } : {}),
        ...(screenshot ? { screenshots: { light: { contentIndex: 1 }, dark: { contentIndex: 2 } } } : {}),
      };
      const result = reply("check_theme", report, verdict !== "changed");
      return screenshot ? withPngs(result, light.png, dark.png) : result;
    },
  );
  server.registerTool(
    "scan_a11y",
    {
      description: "Read the live web accessibility tree and optionally attach a PNG of the measured viewport.",
      inputSchema: z.strictObject({
        ...inspectionFields,
        maxNodes: z.number().int().min(1).max(300).default(150),
        screenshot: z.boolean().default(false),
      }),
    },
    async ({ screenshot, maxNodes, ...options }) => {
      const { url, data } = await inspect(options, async (page) => {
        const { nodes } = axTree.parse(await page.send("Accessibility.getFullAXTree", {}));
        return { nodes, png: screenshot ? await captureKitesurfViewport(page) : undefined };
      });
      const totalNodes = data.nodes.length;
      const nodes = data.nodes.slice(0, maxNodes).map(({ role, name, properties, ...node }) => ({
        ...node,
        role: typeof role?.value === "string" ? role.value.slice(0, 100) : undefined,
        name: typeof name?.value === "string" ? name.value.slice(0, 500) : undefined,
        properties: Object.fromEntries(
          (properties ?? [])
            .filter(({ name, value }) => AX_HINTS.has(name) && value.value !== undefined)
            .map(({ name, value }) => [
              name,
              typeof value.value === "string" ? value.value.slice(0, 100) : value.value,
            ]),
        ),
      }));
      const redirected = describeRedirect(options.source, url);
      const reason = redirected ?? (totalNodes === 0 ? "Kitesurf returned no accessibility nodes" : undefined);
      const report = {
        source: options.source,
        url,
        viewport: options.viewport,
        platform: "web",
        coverage: "browser-ax",
        verdict: reason ? "not-judged" : "measured",
        totalNodes,
        truncated: totalNodes > maxNodes,
        nodes,
        ...(reason ? { reason } : {}),
        ...(data.png ? { screenshot: { contentIndex: 1 } } : {}),
      };
      const result = reply("scan_a11y", report, reason !== undefined);
      return data.png ? withPngs(result, data.png) : result;
    },
  );
  server.registerTool(
    "check_animation",
    {
      description:
        "Sample finite animations at 10%, 50% and 90%, or compare positive-duration CSS motion between reduced-motion preferences.",
      inputSchema: z.strictObject({
        ...inspectionFields,
        selector: z.string().min(1).max(300).optional(),
        maxAnimations: z.number().int().min(1).max(30).default(12),
        reducedMotion: z
          .enum(["native", "css"])
          .optional()
          .describe(
            "Compare no-preference and reduce using browser media or readable document CSS. In changes, null marks an inactive computed animation or transition.",
          ),
      }),
    },
    async ({ selector, maxAnimations, reducedMotion, ...options }) => {
      const { url, data } = await inspect(options, async (page) => {
        const preference = reducedMotion ? await inspectMotionPreference(page, reducedMotion, selector) : undefined;
        const samples = await page.evaluate<ReturnType<typeof animationSamples>>(
          `(${animationSamples.toString()})(${JSON.stringify(selector ?? null)}, ${maxAnimations})`,
        );
        return { ...samples, ...(preference ? { preference } : {}) };
      });
      const redirected = describeRedirect(options.source, url);
      const preferenceMeasured = data.preference && data.preference.verdict !== "not-judged";
      const reason =
        redirected ??
        (!preferenceMeasured && data.animations.length === 0
          ? (data.preference?.reason ?? "No finite document-timeline animation could be sampled")
          : undefined);
      const verdict = reason
        ? "not-judged"
        : (data.preference && data.preference.verdict !== "measured") || Object.values(data.skipped).some(Boolean)
          ? "partial"
          : "measured";
      return reply(
        "check_animation",
        {
          source: options.source,
          url,
          viewport: options.viewport,
          coverage: preferenceMeasured ? data.preference!.coverage : "waapi",
          verdict,
          ...data,
          ...(selector ? { selector } : {}),
          ...(reason ? { reason } : {}),
        },
        verdict === "not-judged",
      );
    },
  );
  server.registerTool(
    "scan_handlers",
    {
      description: "Inventory event listener registrations during page startup and event properties on elements.",
      inputSchema: z.strictObject({
        ...inspectionFields,
        maxElements: z.number().int().min(1).max(200).default(80),
      }),
    },
    async ({ maxElements, ...options }) => {
      const { url, data } = await inspect(
        options,
        async (page) => {
          await waitForKitesurfLoad(page);
          return handlerSurface.parse(await page.evaluate(collectHandlerSurfaceScript(maxElements, false)));
        },
        async (cdp) => {
          await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: handlerPatchScript(1000, false) });
        },
      );
      const { initialized, ...surface } = data;
      const reason =
        describeRedirect(options.source, url) ??
        (!initialized ? "Kitesurf did not install the registration recorder before navigation" : undefined);
      return reply(
        "scan_handlers",
        {
          source: options.source,
          url,
          viewport: options.viewport,
          coverage: "initial-registrations",
          verdict: reason ? "not-judged" : surface.truncated ? "partial" : "measured",
          ...surface,
          ...(reason ? { reason } : {}),
        },
        reason !== undefined,
      );
    },
  );
}
