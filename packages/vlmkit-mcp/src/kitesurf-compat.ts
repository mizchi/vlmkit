import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { analyzeCopy, INVISIBLE_REASONS, parseCopyManifest } from "@mizchi/vlmkit-judge/copy.ts";
import { COLLECT_RAW_TEXT, COLLECT_TEXT_VISIBILITY } from "@mizchi/vlmkit-markup/inspect/copy-measurement.ts";
import {
  collectLayoutRects,
  evaluateLayoutRule,
  layoutViewportHeight,
  type LayoutRuleResult,
} from "@mizchi/vlmkit-markup/inspect/layout-contract-rules.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toolResult } from "./tool-result.ts";

export const KITESURF_COMPATIBLE_TOOLS = ["check_layout", "check_copy"] as const;

export interface MeasurementOptions {
  source: string;
  viewport: { width: number; height: number };
  expression: string;
  timeout?: number;
  waitUntil?: "domcontentloaded" | "load" | "networkidle";
}

export type MeasurePage = (options: MeasurementOptions) => Promise<{ url: string; data: unknown }>;

export const layoutRuleFields = {
  selector: z.string(),
  at: z.number().describe("Viewport width this rule is checked at."),
  width: z.number().optional(),
  tolerance: z.number().optional(),
  minWidth: z.number().optional(),
  maxWidth: z.number().optional(),
  minHeight: z.number().optional(),
  perRow: z.number().optional().describe("Modal number of matches per visual row."),
  fullWidth: z.boolean().optional(),
  above: z.string().optional().describe("Selector whose matches must all start below this rule's matches."),
  count: z.number().optional(),
  visible: z.boolean().optional(),
};
const layoutRule = z.strictObject({ ...layoutRuleFields, at: layoutRuleFields.at.int().positive() });

const layoutMeasurement = z.object({
  rects: z.record(
    z.string(),
    z.array(z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() })),
  ),
  invalid: z.array(z.string()),
});

const copyMeasurement = z.object({
  text: z.string(),
  visibility: z.object({ visible: z.string(), invisible: z.array(z.object({ reason: z.string(), text: z.string() })) }),
});

function gateResult(summary: string, report: Record<string, unknown>, failed: boolean) {
  return { content: toolResult(summary, report, failed).content, structuredContent: report, isError: failed };
}

export function registerKitesurfCompatibility(server: McpServer, measure: MeasurePage): void {
  server.registerTool(
    "check_layout",
    {
      description:
        "Check the vlmkit layout contract at each requested viewport using Kitesurf and the same geometry rules.",
      inputSchema: z.strictObject({
        source: z.string().describe("HTTPS URL on the configured origin."),
        contract: z.strictObject({ rules: z.array(layoutRule).min(1) }),
      }),
    },
    async ({ source, contract }) => {
      const results: LayoutRuleResult[] = [];
      const invalidSelectors = new Set<string>();
      let redirected: string | undefined;
      const widths = [...new Set(contract.rules.map((rule) => rule.at))].sort((a, b) => b - a);
      for (const width of widths) {
        const rules = contract.rules.filter((rule) => rule.at === width);
        const selectors = [
          ...new Set(rules.flatMap((rule) => (rule.above ? [rule.selector, rule.above] : [rule.selector]))),
        ];
        const serialized = JSON.stringify(selectors).replaceAll("<", "\\u003c");
        const measurement = await measure({
          source,
          viewport: { width, height: layoutViewportHeight(width) },
          expression: `(${collectLayoutRects.toString()})(${serialized})`,
        });
        redirected ??= describeRedirect(source, measurement.url) ?? undefined;
        const { rects, invalid } = layoutMeasurement.parse(measurement.data);
        for (const selector of invalid) invalidSelectors.add(selector);
        for (const rule of rules)
          results.push(
            evaluateLayoutRule(rule, {
              viewport: width,
              rects: rects[rule.selector] ?? [],
              ...(rule.above ? { aboveRects: rects[rule.above] ?? [] } : {}),
            }),
          );
      }
      const passed = results.filter((result) => result.passed).length;
      const total = results.length;
      const done = passed === total && !redirected && invalidSelectors.size === 0;
      const report = {
        source,
        results,
        passed,
        total,
        done,
        ...(redirected ? { redirected } : {}),
        ...(invalidSelectors.size ? { invalidSelectors: [...invalidSelectors] } : {}),
      };
      return gateResult(`check_layout: ${done ? "SATISFIED" : "VIOLATED"} (${passed}/${total} rules)`, report, !done);
    },
  );
  server.registerTool(
    "check_copy",
    {
      description:
        "Check the page's initial rendered copy in Kitesurf for missing, forbidden, invisible, and placeholder text. Does not open disclosure controls or settle animations.",
      inputSchema: z.strictObject({
        source: z.string().describe("HTTPS URL on the configured origin."),
        manifest: z.string().optional().describe("Inline copy manifest (Markdown or plain text)."),
        forbid: z.string().optional().describe("Inline forbidden copy list (Markdown or plain text)."),
        allowInvisible: z.array(z.enum(INVISIBLE_REASONS)).min(1).optional(),
        timeout: z.number().int().min(1).max(60_000).optional(),
        waitUntil: z.enum(["domcontentloaded", "load", "networkidle"]).optional(),
      }),
    },
    async ({ source, manifest, forbid, allowInvisible, timeout, waitUntil }) => {
      const measurement = await measure({
        source,
        viewport: { width: 1280, height: 720 },
        timeout,
        waitUntil,
        expression: `({ text: ${COLLECT_RAW_TEXT}, visibility: ${COLLECT_TEXT_VISIBILITY} })`,
      });
      const { text, visibility } = copyMeasurement.parse(measurement.data);
      const report = analyzeCopy({
        source,
        pageText: text,
        visibleText: visibility.visible,
        invisibleChunks: visibility.invisible,
        allowInvisible,
        manifestLines: manifest === undefined ? undefined : parseCopyManifest(manifest),
        forbiddenLines: forbid === undefined ? undefined : parseCopyManifest(forbid),
      });
      const redirected = describeRedirect(source, measurement.url);
      if (redirected) report.issues.unshift({ kind: "redirected", severity: "suspect", message: redirected });
      const failed = report.issues.length > 0;
      return gateResult(
        `check_copy: ${failed ? `${report.issues.length} suspect issue(s)` : "ok"}`,
        {
          ...report,
          coverage: "initial-render",
        },
        failed,
      );
    },
  );
}
