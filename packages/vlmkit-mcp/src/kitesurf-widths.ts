import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import {
  analyzeBoundary,
  collectStylesScript,
  collapseSweepOverflow,
  deriveBreakpointIssues,
  deriveSweepIssues,
  extractBreakpoints,
  extractRangeSyntaxBreakpoints,
} from "@mizchi/vlmkit-markup/stress/breakpoint-measurement.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MeasurePage, MeasurementOptions } from "./kitesurf-compat.ts";
import { waitForKitesurfLoad, type InspectKitesurfPage } from "./kitesurf-flow.ts";
import { measureResponsiveWidth, pageFields, reply, viewportHeight, viewportWidth } from "./kitesurf-static.ts";
import { COLLECT_VERISS_INPUT, readVerissInput } from "./kitesurf-veriss.ts";

const widthFields = {
  source: pageFields.source,
  timeout: pageFields.timeout,
  waitUntil: pageFields.waitUntil,
  height: viewportHeight.default(900),
};
const BREAKPOINT_LIMIT = 8;
const SWEEP_LIMIT = 24;
const boundaryWidth = z.number().int().min(129).max(1279);
type WidthOptions = Omit<MeasurementOptions, "expression" | "viewport"> & { height: number };
type BreakpointDiscovery =
  | { breakpoints: { value: number; raw: string[] }[]; incomplete?: string }
  | { skipped: string; omitted?: string[] };

const widthSample = z.object({
  horizontalOverflow: z.number().nonnegative(),
  elements: z.array(
    z.object({
      selector: z.string(),
      hidden: z.boolean(),
      display: z.string(),
      position: z.string(),
      float: z.string(),
      flexDirection: z.string(),
      flexWrap: z.string(),
      gridColumnCount: z.number().int().nonnegative(),
      order: z.string(),
      textAlign: z.string(),
    }),
  ),
});

async function measureWidth(
  measure: MeasurePage,
  { height, ...options }: WidthOptions,
  width: number,
  expression: string,
) {
  const { url, data } = await measure({ ...options, viewport: { width, height }, expression });
  const redirected = describeRedirect(options.source, url);
  if (redirected) throw new Error(redirected);
  return data;
}

async function discoverBreakpoints(
  measure: MeasurePage,
  options: WidthOptions,
  resourceOrigins: ReadonlySet<string>,
): Promise<BreakpointDiscovery> {
  const capture = await measureWidth(measure, options, 1280, COLLECT_VERISS_INPUT);
  const input = await readVerissInput(capture, { ...options, resourceOrigins });
  if ("skipped" in input) return input;
  const rawByWidth = new Map<number, Set<string>>();
  for (const { value, raw } of [...extractBreakpoints(input.css), ...extractRangeSyntaxBreakpoints(input.css)]) {
    const raws = rawByWidth.get(value) ?? new Set<string>();
    raws.add(raw);
    rawByWidth.set(value, raws);
  }
  // @import rules can contain additional breakpoints outside the collected sheets.
  return {
    breakpoints: [...rawByWidth].sort(([a], [b]) => a - b).map(([value, raw]) => ({ value, raw: [...raw] })),
    incomplete: /@import\s/i.test(input.css) ? "Imported stylesheets were not inspected" : undefined,
  };
}

const uniqueWidths = (widths: number[]) => [...new Set(widths)].sort((a, b) => a - b);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
type ResponsiveSample = { width: number } & (
  | Awaited<ReturnType<typeof measureResponsiveWidth>>
  | { error: string; verdict: "not-judged" }
);

async function measureWidths(
  measure: MeasurePage,
  inspect: InspectKitesurfPage | undefined,
  options: WidthOptions,
  startWidth: number | undefined,
  liveResize: boolean,
  run: (measure: MeasurePage) => Promise<void>,
) {
  if (!liveResize) return run(measure);
  if (!inspect) throw new Error("Live resize requires VLMKIT_KITESURF_TRANSPORT=websocket");
  if (options.waitUntil === "networkidle") throw new Error("Live resize supports domcontentloaded or load");
  if (startWidth === undefined) return;
  await inspect(
    {
      source: options.source,
      timeout: options.timeout,
      viewport: { width: startWidth, height: options.height },
    },
    async (page) => {
      if (options.waitUntil === "load") await waitForKitesurfLoad(page);
      let width: number | undefined;
      await run(async ({ viewport, expression }) => {
        if (width !== viewport.width) {
          if (width !== undefined || startWidth !== viewport.width) {
            await page.send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1, mobile: false });
          }
          await page.poll(
            async () => (await page.evaluate<boolean>(`innerWidth === ${viewport.width}`)) || null,
            `Kitesurf did not resize to ${viewport.width}px`,
          );
          await page.evaluate("new Promise(resolve => requestAnimationFrame(() => resolve(true)))", true);
          width = viewport.width;
        }
        const url = await page.evaluate<string>("location.href");
        if (new URL(url).origin !== new URL(options.source).origin)
          throw new Error("The resized page left its allowed origin");
        return { url, data: await page.evaluate(expression) };
      });
    },
  );
}

export function registerKitesurfWidthTools(
  server: McpServer,
  measure: MeasurePage,
  resourceOrigins: ReadonlySet<string>,
  inspect?: InspectKitesurfPage,
): void {
  const liveResizeField = inspect
    ? {
        liveResize: z.boolean().default(false).describe("Measure widths in one page."),
      }
    : {};
  server.registerTool(
    "scan_breakpoints",
    {
      description: "Discover CSS media width breakpoints in the authored stylesheets of a rendered page.",
      inputSchema: z.strictObject(widthFields),
    },
    async (options) => {
      const report = await discoverBreakpoints(measure, options, resourceOrigins);
      return reply(
        "scan_breakpoints",
        { source: options.source, ...report },
        "skipped" in report || !!report.incomplete,
      );
    },
  );
  server.registerTool(
    "check_breakpoints",
    {
      description:
        "Check media-query boundaries by rendering at B-1, B and B+1. Supports an optional bounded overflow sweep.",
      inputSchema: z.strictObject({
        ...widthFields,
        breakpoints: z.array(boundaryWidth).min(1).max(BREAKPOINT_LIMIT).optional(),
        maxElements: z.number().int().min(1).max(800).default(500),
        sweep: z.boolean().default(false),
        sweepMin: viewportWidth.default(320),
        sweepMax: viewportWidth.default(1280),
        sweepStep: z.number().int().min(5).default(50),
        ...liveResizeField,
      }),
    },
    async ({
      breakpoints,
      maxElements,
      sweep: doSweep,
      sweepMin,
      sweepMax,
      sweepStep,
      liveResize: requestedLiveResize,
      ...options
    }) => {
      const liveResize = requestedLiveResize === true;
      const discovered: BreakpointDiscovery = breakpoints
        ? { breakpoints: uniqueWidths(breakpoints).map((value) => ({ value, raw: [] })) }
        : await discoverBreakpoints(measure, options, resourceOrigins);
      if ("skipped" in discovered) return reply("check_breakpoints", { verdict: "not-judged", ...discovered }, true);
      const candidates = discovered.breakpoints.filter(({ value }) => boundaryWidth.safeParse(value).success);
      const selected = candidates.slice(0, BREAKPOINT_LIMIT);
      const skippedBreakpoints = discovered.breakpoints
        .map(({ value }) => value)
        .filter((value) => !selected.some((breakpoint) => breakpoint.value === value));
      const count = Math.floor((sweepMax - sweepMin) / sweepStep) + 1;
      if (doSweep && (count < 1 || count > SWEEP_LIMIT))
        throw new Error(`The overflow sweep must use 1–${SWEEP_LIMIT} widths`);
      const sweepWidths = doSweep ? Array.from({ length: count }, (_, i) => sweepMin + i * sweepStep) : [];
      const boundaryWidths = new Set(selected.flatMap(({ value }) => [value - 1, value, value + 1]));
      const samples = new Map<number, z.infer<typeof widthSample> & { width: number }>();
      const errors: { width: number; error: string }[] = [];
      const requestedWidths = uniqueWidths([...boundaryWidths, ...sweepWidths]);
      await measureWidths(measure, inspect, options, requestedWidths[0], liveResize, async (samplePage) => {
        for (const width of requestedWidths) {
          try {
            const expression = boundaryWidths.has(width)
              ? collectStylesScript(maxElements)
              : `({ horizontalOverflow: Math.max(0, (document.scrollingElement || document.documentElement).scrollWidth - innerWidth), elements: [] })`;
            const sample = widthSample.parse(await measureWidth(samplePage, options, width, expression));
            samples.set(width, { width, ...sample });
          } catch (error) {
            errors.push({ width, error: message(error) });
          }
        }
      });
      const results = selected.flatMap(({ value, raw }) => {
        const below = samples.get(value - 1),
          at = samples.get(value),
          above = samples.get(value + 1);
        if (!below || !at || !above) return [];
        return [
          {
            value,
            raw,
            ...analyzeBoundary(below, at, above),
            samples: [below, at, above].map(({ width, horizontalOverflow }) => ({ width, horizontalOverflow })),
          },
        ];
      });
      const issues = deriveBreakpointIssues(results);
      const sweepMeasurements = sweepWidths.flatMap((width) => (samples.has(width) ? [samples.get(width)!] : []));
      const sweep = doSweep
        ? {
            min: sweepMin,
            max: sweepMax,
            step: sweepStep,
            sampledWidths: sweepMeasurements.length,
            // A missing measurement must not bridge two observed overflow ranges.
            overflowRanges: collapseSweepOverflow(
              sweepWidths.map((width) => samples.get(width) ?? { width, horizontalOverflow: 0 }),
            ),
          }
        : undefined;
      if (sweep) issues.push(...deriveSweepIssues(sweep));
      const incomplete = errors.length > 0 || skippedBreakpoints.length > 0 || !!discovered.incomplete;
      const violated = issues.some(({ severity }) => severity === "suspect");
      return reply(
        "check_breakpoints",
        {
          source: options.source,
          height: options.height,
          coverage: liveResize ? "live-resize" : "independent-renders",
          verdict: violated ? "defects" : incomplete ? "not-judged" : "clean",
          results,
          issues,
          errors,
          skippedBreakpoints,
          ...(discovered.incomplete ? { incomplete: discovered.incomplete } : {}),
          ...(sweep ? { sweep } : {}),
        },
        violated || incomplete,
      );
    },
  );
  server.registerTool(
    "check_responsive",
    {
      description:
        "Check rendered integrity and starved text across specified widths or authored media-query boundaries.",
      inputSchema: z.strictObject({
        ...widthFields,
        viewports: z.array(viewportWidth).min(1).max(SWEEP_LIMIT).optional(),
        minWidth: viewportWidth.optional(),
        maxWidth: viewportWidth.optional(),
        ...liveResizeField,
      }),
    },
    async ({ viewports, minWidth: min, maxWidth: max, liveResize: requestedLiveResize, ...options }) => {
      const liveResize = requestedLiveResize === true;
      const minWidth = min ?? (viewports ? Math.min(...viewports) : 320);
      const maxWidth = max ?? (viewports ? Math.max(...viewports) : 1280);
      if (minWidth > maxWidth) throw new Error("minWidth must be no larger than maxWidth");
      if (viewports?.some((width) => width < minWidth || width > maxWidth)) {
        throw new Error("viewports must fit the requested width range");
      }
      const discovered = viewports ? undefined : await discoverBreakpoints(measure, options, resourceOrigins);
      const authoredBreakpoints = discovered && "breakpoints" in discovered ? discovered.breakpoints : [];
      const candidates = uniqueWidths(
        viewports ??
          [
            minWidth,
            Math.floor((minWidth + maxWidth) / 2),
            maxWidth,
            ...authoredBreakpoints.flatMap(({ value }) => [value - 1, value, value + 1]),
          ].filter((width) => width >= minWidth && width <= maxWidth),
      );
      const widths =
        candidates.length <= SWEEP_LIMIT
          ? candidates
          : Array.from(
              { length: SWEEP_LIMIT },
              (_, i) => candidates[Math.round((i * (candidates.length - 1)) / (SWEEP_LIMIT - 1))]!,
            );
      const samples: ResponsiveSample[] = [];
      let missing = false;
      let violated = false;
      await measureWidths(measure, inspect, options, widths[0], liveResize, async (samplePage) => {
        for (const width of widths) {
          try {
            const result = await measureResponsiveWidth(samplePage, {
              ...options,
              viewport: { width, height: options.height },
            });
            violated ||= result.verdict === "defects" || result.starvedText.some(({ severity }) => severity === "fail");
            samples.push({ width, ...result });
          } catch (error) {
            missing = true;
            samples.push({ width, error: message(error), verdict: "not-judged" });
          }
        }
      });
      const discoveryError = discovered && ("skipped" in discovered ? discovered.skipped : discovered.incomplete);
      const unmeasuredWidths = candidates.filter((width) => !widths.includes(width));
      const incomplete = missing || !!discoveryError || unmeasuredWidths.length > 0;
      return reply(
        "check_responsive",
        {
          source: options.source,
          height: options.height,
          coverage: liveResize ? "live-resize" : "sampled-widths",
          verdict: violated ? "defects" : incomplete ? "not-judged" : "clean",
          samples,
          unmeasuredWidths,
          ...(discoveryError ? { discoveryError } : {}),
        },
        violated || incomplete,
      );
    },
  );
}
