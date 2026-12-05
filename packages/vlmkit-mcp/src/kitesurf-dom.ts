import { RESOLUTION_PRESETS } from "@mizchi/vlmkit-core/image-resize.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { splitDeltas, STYLE_PROPERTIES } from "@mizchi/vlmkit-markup/component/component-style-measurement.ts";
import { parseDriftAllowRules } from "@mizchi/vlmkit-markup/component/drift-exemption.ts";
import {
  COLLECT_GROUNDING_SCRIPT,
  analyzeGroundingSamples,
  type GroundingScanInput,
} from "@mizchi/vlmkit-markup/inspect/grounding-measurement.ts";
import { INFLATE_SCRIPT, SAMPLE_SCRIPT, judgeInflatedText } from "@mizchi/vlmkit-markup/stress/i18n-measurement.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MeasurePage } from "./kitesurf-compat.ts";
import { pageFields, reply } from "./kitesurf-static.ts";

const componentSample = z.object({
  index: z.number().int().nonnegative(),
  classList: z.string(),
  bbox: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  style: z.record(z.string(), z.string()),
});
const instanceLimit = 30;
const textLayoutSamples = z
  .array(
    z.object({
      path: z.string(),
      tag: z.string(),
      text: z.string(),
      width: z.number(),
      height: z.number(),
      right: z.number(),
      parentRight: z.number(),
      clientWidth: z.number(),
      scrollWidth: z.number(),
    }),
  )
  .max(801);

function collectComponents(selector: string, properties: readonly string[], limit: number) {
  const matches = document.querySelectorAll(selector);
  const instances = Array.from(matches)
    .slice(0, limit)
    .flatMap((el, index) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const computed = getComputedStyle(el);
      if (!width || !height || computed.visibility === "hidden") return [];
      return [
        {
          index,
          bbox: { x, y, width, height },
          classList: el.localName + [...el.classList].map((cls) => "." + cls).join(""),
          style: Object.fromEntries(properties.map((prop) => [prop, computed.getPropertyValue(prop)])),
        },
      ];
    });
  return { instances, matched: matches.length };
}

export function registerKitesurfDom(server: McpServer, measure: MeasurePage): void {
  server.registerTool(
    "check_drift_component",
    {
      description: "Compare tracked computed styles across visible instances of a selector on the initial render.",
      inputSchema: z.strictObject({
        ...pageFields,
        selector: z.string().trim().min(1).max(256),
        referenceIndex: z
          .number()
          .int()
          .min(0)
          .max(instanceLimit - 1)
          .optional(),
        allow: z.array(z.string()).max(50).default([]),
      }),
    },
    async ({ selector, referenceIndex, allow, ...options }) => {
      const rules = parseDriftAllowRules(allow);
      const input = JSON.stringify([selector, STYLE_PROPERTIES, instanceLimit]).replaceAll("<", "\\u003c");
      const { data, url } = await measure({ ...options, expression: `(${collectComponents.toString()})(...${input})` });
      const redirected = describeRedirect(options.source, url);
      if (redirected) return reply("check_drift_component", { verdict: "not-judged", redirected }, true);
      const { instances, matched } = z
        .object({
          instances: z.array(componentSample),
          matched: z.number().int().nonnegative(),
        })
        .parse(data);
      const reference =
        referenceIndex === undefined ? instances[0] : instances.find(({ index }) => index === referenceIndex);
      if (!reference || instances.length < 2) {
        return reply(
          "check_drift_component",
          { verdict: "not-judged", reason: "Need two visible instances and a visible reference", matched },
          true,
        );
      }
      const used = new Set<string>();
      const deltas = instances
        .filter(({ index }) => index !== reference.index)
        .map((instance) => ({
          candidateIndex: instance.index,
          bboxDeltas: {
            width: Math.round(instance.bbox.width - reference.bbox.width),
            height: Math.round(instance.bbox.height - reference.bbox.height),
          },
          ...splitDeltas(instance, reference, rules, used),
        }));
      const violated = deltas.some(({ styleDeltas }) => styleDeltas.length > 0);
      const capped = Math.max(0, matched - instanceLimit);
      return reply(
        "check_drift_component",
        {
          source: options.source,
          selector,
          referenceIndex: reference.index,
          matched,
          instances,
          deltas,
          capped,
          coverage: "computed-style",
          verdict: violated ? "defects" : capped ? "not-judged" : "clean",
          unusedAllowRules: rules.filter(({ raw }) => !used.has(raw)).map(({ raw }) => raw),
        },
        violated || capped > 0,
      );
    },
  );
  server.registerTool(
    "check_grounding",
    {
      description:
        "Read the initial screen's action map and check where browser hit-testing reaches or misses interactive targets.",
      inputSchema: z.strictObject({
        ...pageFields,
        resolution: z
          .union([
            z.enum(
              Object.keys(RESOLUTION_PRESETS) as [
                keyof typeof RESOLUTION_PRESETS,
                ...(keyof typeof RESOLUTION_PRESETS)[],
              ],
            ),
            z.strictObject({
              maxWidth: z.number().int().min(1).max(1920),
              maxHeight: z.number().int().min(1).max(1920),
            }),
          ])
          .optional(),
        precisionFloor: z.number().int().min(1).max(100).optional(),
        aimMargin: z.number().int().min(1).max(100).optional(),
      }),
    },
    async (options) => {
      const { data, url } = await measure({ ...options, expression: COLLECT_GROUNDING_SCRIPT });
      const redirected = describeRedirect(options.source, url);
      if (redirected) return reply("check_grounding", { verdict: "not-judged", redirected }, true);
      const observed = z
        .object({
          page: z.object({
            viewportWidth: z.number().positive(),
            viewportHeight: z.number().positive(),
            capped: z.number().int().nonnegative(),
          }),
          targets: z.array(z.unknown()).max(300),
        })
        .parse(data) as Omit<GroundingScanInput, "source">;
      const report = analyzeGroundingSamples({ source: options.source, ...observed }, options);
      return reply(
        "check_grounding",
        { ...report, coverage: "initial-render" },
        report.issues.some(({ severity }) => severity === "suspect"),
      );
    },
  );
  server.registerTool(
    "stress_i18n",
    {
      description:
        "Increase word lengths in a disposable render and find overflow, protrusion and wrapping with the CLI's i18n judge.",
      inputSchema: z.strictObject({ ...pageFields, inflate: z.number().min(1).max(3).default(1.4) }),
    },
    async ({ inflate, ...options }) => {
      const { data, url } = await measure({
        ...options,
        expression: `(() => {
          const style = document.createElement("style");
          style.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
          document.head.appendChild(style);
          const before = ${SAMPLE_SCRIPT};
          (${INFLATE_SCRIPT})(${inflate});
          const after = ${SAMPLE_SCRIPT};
          return { before, after };
        })()`,
      });
      const redirected = describeRedirect(options.source, url);
      if (redirected) return reply("stress_i18n", { verdict: "not-judged", redirected }, true);
      const { before, after } = z.object({ before: textLayoutSamples, after: textLayoutSamples }).parse(data);
      const overflowing = judgeInflatedText(before, after, 0.15);
      return reply(
        "stress_i18n",
        {
          html: options.source,
          viewport: options.viewport,
          inflateFactor: inflate,
          totalInspected: before.length,
          overflowing,
        },
        overflowing.some(({ kind }) => kind !== "vertical-wrap"),
      );
    },
  );
}
