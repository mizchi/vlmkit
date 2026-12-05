import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { decodePngBuffer } from "@mizchi/vlmkit-core/png-decode.ts";
import { applySelectorAllowRules, parseSelectorAllowRules } from "@mizchi/vlmkit-judge/allow.ts";
import { judgeColorRoles, type ColorRolesInput } from "@mizchi/vlmkit-judge/color-roles.ts";
import { judgeComposition, type CompositionInput } from "@mizchi/vlmkit-judge/composition.ts";
import { judgeDesignPolicy, type DesignPolicyInput } from "@mizchi/vlmkit-judge/design-policy.ts";
import {
  findOccludedText,
  findTextCollisions,
  judgeAlignment,
  judgeClippedText,
  judgeCollapsedContainers,
  judgeNetworkFailures,
  judgeProtrusions,
  judgeRender,
  judgeResources,
  judgeTextContrast,
  measureInkRatio,
  textContrastCandidates,
  type AlignmentGroup,
  type ClipCandidate,
  type CollapseCandidate,
  type IntegrityExemption,
  type IntegrityFinding,
  type IntegrityTextBlock,
  type NetworkFailure,
  type OcclusionCandidate,
  type ProtrusionCandidate,
  type ResourceSample,
  type TextContrastSample,
} from "@mizchi/vlmkit-judge/integrity.ts";
import { applyAllowRules, parseAllowRules } from "@mizchi/vlmkit-judge/integrity-allow.ts";
import { judgeStarvedText, type StarvedTextSample } from "@mizchi/vlmkit-judge/responsive.ts";
import { extractComponentsFromRgba } from "@mizchi/vlmkit-markup/component/component-bbox.ts";
import {
  COLLECT_ALIGN_GROUPS,
  COLLECT_CLIP_CANDIDATES,
  COLLECT_COLLAPSE_CANDIDATES,
  COLLECT_INTEGRITY_TEXT,
  COLLECT_OCCLUSIONS,
  COLLECT_PROTRUSIONS,
  COLLECT_RESOURCES,
  COLLECT_TEXT_CONTRAST,
  DEFAULT_INTEGRITY_VIEWPORTS,
  integrityFindingKey,
  integrityViewport,
} from "@mizchi/vlmkit-markup/inspect/integrity-measurement.ts";
import {
  analyzeScrollSamples,
  COLLECT_SCROLL_SCRIPT,
  type ScrollScanInput,
} from "@mizchi/vlmkit-markup/inspect/scroll-measurement.ts";
import {
  judgeDesignTokens,
  SAMPLE_SCRIPT as COLLECT_TOKEN_SAMPLES,
  type DesignTokenConfig,
  type DesignTokenSample,
} from "@mizchi/vlmkit-markup/style/design-token-measurement.ts";
import {
  buildDesignSampleScript,
  COLLECT_COLOR_ROLES,
  COLLECT_COMPOSITION,
} from "@mizchi/vlmkit-markup/style/style-measurement.ts";
import { COLLECT_STARVED_TEXT } from "@mizchi/vlmkit-markup/stress/responsive-measurement.ts";
import { analyzeMotionSamples, collectMotionSamples } from "@mizchi/vlmkit-markup/style/motion-measurement.ts";
import { STYLE_SNAPSHOT_FORMAT } from "@mizchi/vlmkit-markup/style/style-snapshot-format.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MeasurePage, MeasurementOptions } from "./kitesurf-compat.ts";
import { KITESURF_DEFAULT_GATES, KITESURF_STATIC_GATES } from "./kitesurf-static-tools.ts";
import { checkVeriss, checkVerissReset, COLLECT_VERISS_INPUT, readVerissInput } from "./kitesurf-veriss.ts";
import { toolResult } from "./tool-result.ts";
import {
  captureKitesurfViewport,
  waitForKitesurfLoad,
  type InspectKitesurfPage,
  type KitesurfCdp,
} from "./kitesurf-flow.ts";

type GateName = (typeof KITESURF_STATIC_GATES)[number];
type CapturePage = (options: Omit<MeasurementOptions, "expression">) => Promise<Buffer>;
interface Evidence {
  blocks: IntegrityTextBlock[];
  clip: ClipCandidate[];
  collapse: CollapseCandidate[];
  protrusions: ProtrusionCandidate[];
  alignment: AlignmentGroup[];
  occlusions: OcclusionCandidate[];
  resources: ResourceSample;
  contrast: { samples: TextContrastSample[] };
  scroll: Omit<ScrollScanInput, "source">;
  composition: CompositionInput;
  design: DesignPolicyInput;
  color: ColorRolesInput;
  tokens: DesignTokenSample[];
  styles: unknown;
  motion: ReturnType<typeof collectMotionSamples>;
  starved: StarvedTextSample[];
}

const skippedIntegrityRules = [
  "js-error",
  "degenerate-render",
  "failed-stylesheet",
  "unstyled-page",
  "stale-har-fixture",
];

const integrityProbes = [
  "blocks",
  "clip",
  "collapse",
  "protrusions",
  "alignment",
  "occlusions",
  "resources",
  "contrast",
  "scroll",
] as const satisfies readonly (keyof Evidence)[];

const gates = {
  check_integrity: {
    description:
      "Check DOM integrity at the given viewport: text overlap, clipping, collapse, protrusion, alignment, occlusion, resource failures visible in the DOM, contrast, and overflow.",
    probes: integrityProbes,
  },
  check_composition: {
    description: "Run vlmkit's composition gate for spacing relationships, alignment rails and heading hierarchy.",
    probes: ["composition"],
  },
  check_design: {
    description: "Run vlmkit's design gate for role-based style signatures and spacing consistency.",
    probes: ["design"],
  },
  check_color: {
    description: "Run vlmkit's color gate for color roles, control boundaries and link cues.",
    probes: ["color"],
  },
  check_tokens: {
    description: "Check computed radius, spacing, z-index and shadow tiers against vlmkit's token scales.",
    probes: ["tokens"],
  },
  check_a11y_contrast: {
    description:
      "Check text against WCAG AA contrast thresholds using the integrity gate's solid-background probe. Reports measurements skipped for composite backgrounds.",
    probes: ["contrast"],
  },
  check_css: {
    description:
      "Run Veriss on the initial rendered DOM and authored CSS. Reports CSS diagnostics, symbolic layout checks and accessibility. Analyzes widths 320–1920 at the selected height.",
    probes: ["styles"],
  },
  check_motion: {
    description:
      "Inventory CSS animations and transitions and check for reduced-motion declarations on the initial render.",
    probes: ["motion", "styles"],
  },
  scan_scroll: {
    description:
      "Inventory scroll containers, hidden overflow and page-level horizontal overflow using vlmkit's scroll scan.",
    probes: ["scroll"],
  },
} as const satisfies Record<GateName, { description: string; probes: readonly (keyof Evidence)[] }>;

export const viewportWidth = z.number().int().min(128).max(1280);
export const viewportHeight = z.number().int().min(128).max(1080);
const viewportSchema = z.strictObject({ width: viewportWidth, height: viewportHeight });
const singleSize = z
  .string()
  .regex(/^\d+x\d+$/)
  .transform((size) => {
    const [width, height] = size.split("x").map(Number);
    return { width, height };
  })
  .pipe(viewportSchema);

export const pageFields = {
  source: z.url().max(2048).describe("HTTPS URL on the configured origin."),
  viewport: viewportSchema.default({ width: 1280, height: 900 }),
  timeout: z.number().int().min(1).max(60_000).optional(),
  waitUntil: z.enum(["domcontentloaded", "load", "networkidle"]).optional(),
};
const allow = z.array(z.string()).max(50).optional().describe("Selector exemptions in selector;reason format.");
const scale = z.array(z.number()).min(1).max(100).optional();
const tokenConfig = z
  .strictObject({
    radius: scale,
    spacing: scale,
    zIndex: scale,
    shadowTiers: z.number().int().nonnegative().optional(),
    tolerance: z.number().nonnegative().optional(),
  })
  .optional();

const measurementSchema = z.record(
  z.string(),
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), data: z.unknown() }),
    z.object({ ok: z.literal(false), error: z.string() }),
  ]),
);

interface GateOptions extends Omit<MeasurementOptions, "expression"> {
  allow?: string[];
  exclude?: string[];
  config?: DesignTokenConfig;
  strict?: boolean;
  maxFindings?: number;
  maxSamples?: number;
}

async function measureEvidence(
  measure: MeasurePage,
  names: readonly GateName[],
  options: GateOptions,
  extra: readonly (keyof Evidence)[] = [],
) {
  const scripts: Record<keyof Evidence, string> = {
    blocks: COLLECT_INTEGRITY_TEXT,
    clip: COLLECT_CLIP_CANDIDATES,
    collapse: COLLECT_COLLAPSE_CANDIDATES,
    protrusions: COLLECT_PROTRUSIONS,
    alignment: COLLECT_ALIGN_GROUPS,
    occlusions: COLLECT_OCCLUSIONS,
    resources: COLLECT_RESOURCES,
    contrast: COLLECT_TEXT_CONTRAST,
    scroll: COLLECT_SCROLL_SCRIPT,
    composition: COLLECT_COMPOSITION,
    design: buildDesignSampleScript(options.exclude),
    color: COLLECT_COLOR_ROLES,
    tokens: COLLECT_TOKEN_SAMPLES,
    styles: COLLECT_VERISS_INPUT,
    motion: `(${collectMotionSamples.toString()})(${options.maxSamples ?? 100})`,
    starved: COLLECT_STARVED_TEXT,
  };
  const probes = new Set([...names.flatMap((name) => [...gates[name].probes]), ...extra]);
  const { source, viewport, timeout, waitUntil } = options;
  const fields = Array.from(probes, (probe) => `${probe}: collect(() => (${scripts[probe]}))`);
  const expression = `(() => {
    const collect = (read) => {
      try { return { ok: true, data: read() }; }
      catch (error) { return { ok: false, error: String(error).slice(0, 500) }; }
    };
    return { ${fields.join(",\n")} };
  })()`;
  const { url, data } = await measure({ source, viewport, timeout, waitUntil, expression });
  const measurements = measurementSchema.parse(data);
  function read<K extends keyof Evidence>(probe: K): Evidence[K] {
    const measured = measurements[probe];
    if (measured?.ok && measured.data != null) return measured.data as Evidence[K];
    throw new Error(`${probe}: ${measured?.ok === false ? measured.error : "missing measurement"}`);
  }
  return { read, redirected: describeRedirect(source, url) };
}

export async function measureResponsiveWidth(measure: MeasurePage, options: GateOptions) {
  const { read, redirected } = await measureEvidence(measure, ["check_integrity"], options, ["starved"]);
  if (redirected) throw new Error(redirected);
  const { width } = options.viewport;
  const integrity = judgeIntegrity(read, options.source, width);
  return { ...integrity, starvedText: judgeStarvedText(read("starved")) };
}

type ReadEvidence = Awaited<ReturnType<typeof measureEvidence>>["read"];

function judgeContrast({ samples }: Evidence["contrast"], width: number, maxFindings?: number) {
  const { candidates, skippedComposite } = textContrastCandidates(samples);
  return {
    ...judgeTextContrast(candidates, skippedComposite, width, maxFindings),
    inspected: samples.length,
    skippedComposite,
  };
}

function judgeIntegrity(read: ReadEvidence, source: string, width: number, maxFindings = 12) {
  const blocks = read("blocks");
  const collisions = findTextCollisions(blocks, width, { maxFindings });
  const clipped = judgeClippedText(read("clip"), width, maxFindings);
  const collapsed = judgeCollapsedContainers(read("collapse"), width);
  const protrusions = judgeProtrusions(read("protrusions"), width, maxFindings);
  const contrast = judgeContrast(read("contrast"), width, maxFindings);
  const occlusions = findOccludedText(read("occlusions"), width);
  const clippedSelectors = new Set([...clipped.findings, ...clipped.exempted].map((item) => item.selector));
  const scroll = analyzeScrollSamples({ source, ...read("scroll") });
  const findings: IntegrityFinding[] = [
    ...judgeResources(read("resources"), width),
    ...collisions.findings,
    ...clipped.findings,
    ...collapsed.findings,
    ...protrusions.findings,
    ...contrast.findings,
    ...judgeAlignment(read("alignment"), width),
    ...occlusions.findings,
    ...scroll.issues
      .filter((issue) => issue.kind !== "clipped-content" || !clippedSelectors.has(issue.selector))
      .map((issue): IntegrityFinding => ({
        ...issue,
        viewport: width,
        severity: issue.kind === "page-overflow-x" ? "fail" : "warn",
      })),
  ];
  return {
    verdict: findings.some((finding) => finding.severity === "fail") ? "defects" : "clean",
    findings,
    exempted: [
      ...collisions.exempted,
      ...clipped.exempted,
      ...collapsed.exempted,
      ...protrusions.exempted,
      ...contrast.exempted,
      ...occlusions.exempted,
    ],
    textBlocks: blocks.length,
    skippedComposite: contrast.skippedComposite,
    skippedRules: skippedIntegrityRules,
  };
}

async function judgeGate(
  name: GateName,
  options: GateOptions,
  read: ReadEvidence,
  resourceOrigins: ReadonlySet<string>,
) {
  const { source, viewport, allow } = options;
  switch (name) {
    case "check_integrity": {
      const report = judgeIntegrity(read, source, viewport.width);
      return { report, failed: report.verdict === "defects" };
    }
    case "check_composition": {
      const report = judgeComposition(read("composition"), { allow });
      return { report, failed: report.findings.some((finding) => finding.severity === "suspect") };
    }
    case "check_design": {
      const report = judgeDesignPolicy(read("design"), { allow });
      return { report, failed: report.findings.some((finding) => finding.severity === "suspect") };
    }
    case "check_color": {
      const report = judgeColorRoles(read("color"), { source, allow });
      return { report, failed: report.findings.some((finding) => finding.severity === "suspect") };
    }
    case "check_tokens": {
      const report = judgeDesignTokens(read("tokens"), options);
      const failed = Boolean(
        options.strict &&
        (report.violations.length || report.shadow.distinctShadows.length > report.shadow.allowedTiers),
      );
      return { report, failed };
    }
    case "check_a11y_contrast": {
      const report = judgeContrast(read("contrast"), viewport.width);
      const rules = parseSelectorAllowRules(allow ?? [], { ruleId: "contrast-below-aa" });
      const { kept, exempted, unused } = applySelectorAllowRules(report.findings, rules, (finding) => finding.selector);
      const failed = kept.length > 0;
      return {
        report: {
          ...report,
          findings: kept,
          exempted: [
            ...report.exempted,
            ...exempted.map(({ finding, rule }) => ({ finding, reason: rule.reason, rule: rule.raw })),
          ],
          unusedAllow: unused.map(({ raw }) => raw),
          verdict: failed ? "defects" : report.inspected > report.skippedComposite ? "clean" : "not-judged",
        },
        failed,
      };
    }
    case "check_css":
      return checkVeriss(read("styles"), viewport.height, { source, timeout: options.timeout, resourceOrigins });
    case "check_motion": {
      const motion = read("motion");
      const styles = await readVerissInput(read("styles"), { source, timeout: options.timeout, resourceOrigins });
      const incomplete = "skipped" in styles;
      const report = analyzeMotionSamples({
        source,
        samples: motion.samples,
        cssText: [motion.cssText, incomplete ? "" : styles.css].join("\n"),
        unreadableStylesheets: incomplete
          ? [...new Set([...motion.unreadable, ...(styles.omitted ?? [styles.skipped])])]
          : [],
      });
      const failed = report.issues.some(({ severity }) => severity === "suspect");
      return {
        report: { ...report, verdict: failed ? "defects" : incomplete ? "not-judged" : "clean" },
        failed: failed || incomplete,
      };
    }
    case "scan_scroll": {
      const report = analyzeScrollSamples({ source, ...read("scroll") });
      return { report, failed: report.issues.some((issue) => issue.kind === "page-overflow-x") };
    }
  }
}

async function runGates(
  measure: MeasurePage,
  names: readonly GateName[],
  options: GateOptions,
  resourceOrigins: ReadonlySet<string>,
) {
  const { read, redirected } = await measureEvidence(measure, names, options);
  const reports: Partial<Record<GateName, Record<string, unknown>>> = {};
  let failed = Boolean(redirected);
  for (const name of names) {
    try {
      const result = await judgeGate(name, options, read, resourceOrigins);
      reports[name] = { ...result.report };
      failed ||= result.failed;
    } catch (error) {
      reports[name] = { verdict: "not-judged", error: error instanceof Error ? error.message : String(error) };
      failed = true;
    }
  }
  return {
    context: {
      source: options.source,
      viewport: options.viewport,
      coverage: "initial-render",
      ...(redirected ? { redirected } : {}),
    },
    reports,
    failed,
  };
}

export function reply(name: string, report: Record<string, unknown>, failed: boolean) {
  const summary = `${name}: ${failed ? "findings or measurement errors" : "completed"}`;
  return { content: toolResult(summary, report, failed).content, structuredContent: report, isError: failed };
}

function integrityDiagnostics(source: string) {
  const origin = new URL(source).origin;
  const runtime: { type: "console-error" | "uncaught-exception"; text: string; sourceUrl?: string }[] = [];
  const failures: NetworkFailure[] = [];
  let truncated = false;

  function append<T>(items: T[], item: T) {
    if (items.length < 50) items.push(item);
    else truncated = true;
  }

  return {
    subscribe: async (cdp: KitesurfCdp) => {
      cdp.on("Runtime.consoleAPICalled", ({ type, args, stackTrace }) => {
        if (type !== "error") return;
        const text = args
          .map(
            ({ value, description }) =>
              (value === null || ["string", "number", "boolean"].includes(typeof value)
                ? String(value)
                : description) ?? "",
          )
          .join(" ")
          .slice(0, 500);
        append(runtime, { type: "console-error", text, sourceUrl: stackTrace?.callFrames?.[0]?.url || undefined });
      });
      cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
        const { text, url, exception } = exceptionDetails;
        append(runtime, {
          type: "uncaught-exception",
          text: (exception?.description ?? text).slice(0, 500),
          sourceUrl: url || undefined,
        });
      });
      cdp.on("Network.responseReceived", ({ type, response }) => {
        if (response.status < 400) return;
        const url = new URL(response.url);
        url.search = "";
        url.hash = "";
        append(failures, {
          url: url.href,
          resourceType: type?.toLowerCase() ?? "other",
          reason: `HTTP ${response.status}`,
          crossOrigin: url.origin !== origin,
        });
      });
      await cdp.send("Runtime.enable", {});
      await cdp.send("Network.enable", {});
    },
    report: () => ({ coverage: "observed-cdp-events", runtime, httpFailures: failures, truncated }),
  };
}

function registerIntegrity(
  server: McpServer,
  measure: MeasurePage,
  capture: CapturePage,
  inspect?: InspectKitesurfPage,
): void {
  server.registerTool(
    "check_integrity",
    {
      description: gates.check_integrity.description,
      inputSchema: z.strictObject({
        ...pageFields,
        viewport: z.union([singleSize, viewportSchema]).optional().describe("One viewport, e.g. 375x700."),
        viewports: z
          .array(viewportWidth)
          .min(1)
          .max(8)
          .optional()
          .describe("Widths to scan. Defaults to 1280, 768 and 375."),
        maxFindings: z.number().int().min(1).max(100).optional(),
        ...(inspect
          ? {
              diagnostics: z
                .boolean()
                .default(false)
                .describe("Observe initial console errors, uncaught exceptions and HTTP failures over direct CDP."),
            }
          : {}),
        pixels: z
          .boolean()
          .default(false)
          .describe("Also test whether the visible viewport paints meaningful content."),
        allow: z
          .array(z.string())
          .max(50)
          .optional()
          .describe("Exemptions in kind[@selector][@viewport];reason format."),
      }),
    },
    async ({ viewport, viewports, allow, pixels, diagnostics, ...options }) => {
      if (viewport && viewports) throw new Error("Give either viewport or viewports");
      if (diagnostics && options.waitUntil === "networkidle")
        throw new Error("Direct CDP diagnostics support domcontentloaded or load");
      const rules = parseAllowRules(allow ?? []);
      const sizes = viewport
        ? [viewport]
        : viewports
          ? [...new Set(viewports)].sort((a, b) => b - a).map(integrityViewport)
          : DEFAULT_INTEGRITY_VIEWPORTS;
      const findings = new Map<string, IntegrityFinding>();
      const exempted: IntegrityExemption[] = [];
      const measured = [];
      let redirected: string | null = null;
      let incomplete = false;
      let pixelsComplete = pixels;
      let diagnosticsComplete = Boolean(diagnostics);
      for (const size of sizes) {
        try {
          const viewportOptions = { ...options, viewport: size };
          const observer = diagnostics && inspect ? integrityDiagnostics(options.source) : undefined;
          let png: Buffer | undefined;
          let pixelError: unknown;
          const directMeasure: MeasurePage =
            observer && inspect
              ? async ({ expression }) => {
                  const { url, data } = await inspect(
                    viewportOptions,
                    async (page) => {
                      if (options.waitUntil !== "domcontentloaded") {
                        await waitForKitesurfLoad(page);
                      }
                      const data = await page.evaluate(expression);
                      if (pixels) {
                        try {
                          png = Buffer.from(await captureKitesurfViewport(page), "base64");
                        } catch (error) {
                          pixelError = error;
                        }
                      }
                      return data;
                    },
                    observer.subscribe,
                  );
                  return { url, data };
                }
              : measure;
          const { read, redirected: redirect } = await measureEvidence(
            directMeasure,
            ["check_integrity"],
            viewportOptions,
          );
          redirected ??= redirect;
          const report = judgeIntegrity(read, options.source, size.width, options.maxFindings);
          const measurement: Record<string, unknown> = {
            ...size,
            textBlocks: report.textBlocks,
            skippedComposite: report.skippedComposite,
          };
          if (observer) {
            const diagnosticReport = observer.report();
            measurement.diagnostics = diagnosticReport;
            if (diagnosticReport.truncated || redirect) {
              diagnosticsComplete = false;
              incomplete = true;
            }
            report.findings.push(...judgeNetworkFailures(diagnosticReport.httpFailures, size.width));
            for (const event of diagnosticReport.runtime) {
              report.findings.push({
                kind: "js-error",
                severity: "warn",
                viewport: size.width,
                message: `${event.type === "console-error" ? "console.error" : "Uncaught exception"}: ${event.text}`,
                evidence: event,
              });
            }
          }
          if (pixels && !redirect) {
            try {
              if (pixelError) throw pixelError;
              const shot = decodePngBuffer(png ?? (await capture(viewportOptions)));
              if (shot.width !== size.width || shot.height !== size.height)
                throw new Error("Screenshot dimensions differ from the requested viewport");
              const stats = {
                inkRatio: measureInkRatio(shot.data, shot.width, shot.height, 3),
                componentCount: extractComponentsFromRgba(shot.data, shot.width, shot.height).length,
                textBlocks: read("blocks").filter(
                  (block) =>
                    block.x < shot.width &&
                    block.x + block.width > 0 &&
                    block.y < shot.height &&
                    block.y + block.height > 0,
                ).length,
              };
              const issue = judgeRender(stats, size.width);
              if (issue) report.findings.push(issue);
              measurement.pixels = { ...stats, scope: "visible-viewport" };
            } catch (error) {
              incomplete = true;
              pixelsComplete = false;
              measurement.pixelError = error instanceof Error ? error.message : String(error);
            }
          } else if (pixels) pixelsComplete = false;
          for (const finding of report.findings) {
            const key = integrityFindingKey(finding);
            const existing = findings.get(key);
            if (!existing) findings.set(key, finding);
            else {
              const observed = (existing.viewports ??= [existing.viewport]);
              if (!observed.includes(finding.viewport)) observed.push(finding.viewport);
            }
          }
          exempted.push(...report.exempted);
          measured.push(measurement);
        } catch (error) {
          incomplete = true;
          pixelsComplete = false;
          diagnosticsComplete = false;
          measured.push({ ...size, error: error instanceof Error ? error.message : String(error) });
        }
      }
      const applied = applyAllowRules([...findings.values()], rules);
      const hasDefects = !!redirected || applied.findings.some((finding) => finding.severity === "fail");
      return reply(
        "check_integrity",
        {
          source: options.source,
          coverage: "initial-render",
          verdict: hasDefects ? "defects" : incomplete ? "not-judged" : "clean",
          findings: applied.findings,
          exempted: [...exempted, ...applied.exempted],
          viewports: measured,
          skippedRules: skippedIntegrityRules.filter(
            (rule) =>
              (rule !== "degenerate-render" || !pixelsComplete) &&
              (rule !== "failed-stylesheet" || !diagnosticsComplete),
          ),
          ...(redirected ? { redirected } : {}),
          ...(applied.unusedRules.length && !incomplete ? { unusedAllowRules: applied.unusedRules } : {}),
        },
        hasDefects || incomplete,
      );
    },
  );
}

export function registerKitesurfStaticTools(
  server: McpServer,
  measure: MeasurePage,
  resourceOrigins: ReadonlySet<string>,
  capture: CapturePage,
  inspect?: InspectKitesurfPage,
): void {
  registerIntegrity(server, measure, capture, inspect);
  for (const name of KITESURF_STATIC_GATES.slice(1)) {
    server.registerTool(
      name,
      {
        description: gates[name].description,
        inputSchema: z.strictObject({
          ...pageFields,
          ...(name === "check_css"
            ? { viewport: z.union([singleSize, viewportSchema]).default({ width: 1280, height: 800 }) }
            : {}),
          ...(name === "check_design" ? { exclude: z.array(z.string()).max(50).optional(), allow } : {}),
          ...(name === "check_composition" || name === "check_color" || name === "check_a11y_contrast"
            ? { allow }
            : {}),
          ...(name === "check_tokens" ? { config: tokenConfig, strict: z.boolean().optional() } : {}),
          ...(name === "check_motion" ? { maxSamples: z.number().int().min(1).max(200).optional() } : {}),
        }),
      },
      async (options) => {
        const { context, reports, failed } = await runGates(measure, [name], options as GateOptions, resourceOrigins);
        return reply(name, { ...reports[name], ...context }, failed);
      },
    );
  }
  server.registerTool(
    "check_static",
    {
      description:
        "Run selected deterministic gates against one Kitesurf render. Defaults to seven DOM gates. Opt into Veriss or motion explicitly.",
      inputSchema: z.strictObject({
        ...pageFields,
        checks: z.array(z.enum(KITESURF_STATIC_GATES)).min(1).max(KITESURF_STATIC_GATES.length).optional(),
      }),
    },
    async ({ checks, ...options }) => {
      const { context, reports, failed } = await runGates(
        measure,
        checks ? [...new Set(checks)] : KITESURF_DEFAULT_GATES,
        options,
        resourceOrigins,
      );
      return reply("check_static", { ...context, reports }, failed);
    },
  );
  server.registerTool(
    "check_reset",
    {
      description: "Run Veriss's static UA and reset stylesheet matrix on the captured DOM and CSS.",
      inputSchema: z.strictObject({
        source: pageFields.source,
        timeout: pageFields.timeout,
        waitUntil: pageFields.waitUntil,
        viewports: z.array(viewportWidth).min(1).max(8).default([1280]),
        height: viewportHeight.default(800),
        uas: z
          .array(z.enum(["chromium", "firefox", "webkit"]))
          .min(1)
          .max(3)
          .optional(),
        resets: z.array(z.string().max(50)).min(1).max(10).optional(),
      }),
    },
    async ({ viewports, height, ...options }) => {
      const widths = [...new Set(viewports)];
      const { read, redirected } = await measureEvidence(measure, ["check_css"], {
        ...options,
        viewport: { width: widths[0]!, height },
      });
      if (redirected) return reply("check_reset", { verdict: "not-judged", redirected }, true);
      const result = await checkVerissReset(read("styles"), { ...options, widths, height, resourceOrigins });
      return reply("check_reset", result.report, result.failed);
    },
  );
  server.registerTool(
    "scan_style",
    {
      description: "Capture design, composition and color evidence once in the CLI's style snapshot format.",
      inputSchema: z.strictObject({ ...pageFields, exclude: z.array(z.string()).max(50).default([]) }),
    },
    async (options) => {
      const { read, redirected } = await measureEvidence(
        measure,
        ["check_design", "check_composition", "check_color"],
        options,
      );
      return reply(
        "scan_style",
        {
          format: STYLE_SNAPSHOT_FORMAT,
          source: options.source,
          viewport: options.viewport,
          redirect: redirected,
          exclude: options.exclude,
          design: read("design"),
          composition: read("composition"),
          color: read("color"),
        },
        Boolean(redirected),
      );
    },
  );
}
