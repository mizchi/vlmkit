import {
  A11Y_TOUCH_SAMPLE_SCRIPT,
  analyzeTouchSamples,
  type A11yTouchRawSample,
} from "@mizchi/vlmkit-markup/a11y-touch-measurement.ts";
import { runTouchPolicy, type TouchPolicy } from "@mizchi/vlmkit-markup/touch-policy.ts";
import { applySelectorAllowRules, parseSelectorAllowRules } from "@mizchi/vlmkit-judge/allow.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MeasurePage } from "./kitesurf-compat.ts";
import { pageFields, reply } from "./kitesurf-static.ts";
import { callWorkerMarkupCore } from "./worker-markup-core.ts";

export const workerTouchPolicy: TouchPolicy = (level, targets) => runTouchPolicy(level, targets, callWorkerMarkupCore);

export function registerKitesurfTouch(server: McpServer, measure: MeasurePage): void {
  server.registerTool(
    "check_a11y_touch",
    {
      description: "Check rendered touch targets using the CLI's WCAG AA or AAA thresholds and exceptions.",
      inputSchema: z.strictObject({
        ...pageFields,
        level: z.enum(["AA", "AAA"]).default("AA"),
        allow: z.array(z.string()).max(50).default([]),
      }),
    },
    async ({ level, allow, ...options }) => {
      const rules = parseSelectorAllowRules(allow, { ruleId: "target-undersized" });
      const { data, url } = await measure({
        ...options,
        expression: `(() => {
          const style = document.createElement("style");
          style.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
          document.head.appendChild(style);
          try { return (${A11Y_TOUCH_SAMPLE_SCRIPT}); } finally { style.remove(); }
        })()`,
      });
      const redirected = describeRedirect(options.source, url);
      if (redirected) return reply("check_a11y_touch", { verdict: "not-judged", redirected }, true);
      if (!Array.isArray(data)) throw new Error("Kitesurf did not collect touch targets");
      const report = analyzeTouchSamples(data as A11yTouchRawSample[], level, workerTouchPolicy);
      const { kept, exempted, unused } = applySelectorAllowRules(report.failures, rules, (finding) => finding.path);
      return reply(
        "check_a11y_touch",
        {
          source: options.source,
          viewport: options.viewport,
          level,
          ...report,
          failures: kept,
          exempted: exempted.map(({ finding, rule }) => ({
            finding,
            reason: rule.reason,
            rule: rule.raw.split(";")[0],
          })),
          unusedAllow: unused.map(({ raw }) => raw),
        },
        kept.length > 0,
      );
    },
  );
}
