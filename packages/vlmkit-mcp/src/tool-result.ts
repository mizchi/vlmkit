/**
 * The MCP tool shape and its result envelope.
 *
 * Split out of `tools.ts` so `gate-tool.ts` can build tools without importing
 * the tool list — otherwise the list would import the adapter and the adapter
 * the list.
 */

import type { z } from "zod";
import type { FlowVerifyReport } from "@mizchi/vlmkit-markup/inspect/flow-steps.ts";

type TextContent = { type: "text"; text: string };
type PngContent = { type: "image"; mimeType: "image/png"; data: string };

export interface McpToolResult {
  /** The verdict and report, followed by any evidence images. */
  content: [TextContent, ...PngContent[]];
  /** True when the gate failed (verdict NOT ok/done). Surfaced to isError. */
  failed: boolean;
  /** The raw structured report, for tests and structured-content clients. */
  structured: unknown;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, z.ZodType>;
  run: (args: Record<string, unknown>) => Promise<McpToolResult>;
}

export function toolResult(summary: string, structured: unknown, failed: boolean): McpToolResult {
  return {
    content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(structured, null, 2)}` }],
    failed,
    structured,
  };
}

export function flowToolResult(summary: string, report: FlowVerifyReport) {
  const images: PngContent[] = [];
  const steps = report.steps.map(({ screenshot, ...step }) => {
    if (!screenshot) return step;
    images.push({ type: "image", mimeType: "image/png", data: screenshot });
    return { ...step, screenshot: { contentIndex: images.length, mimeType: "image/png" } };
  });
  const structured = { ...report, steps };
  const result = toolResult(summary, structured, !report.done);
  result.content.push(...images);
  return { ...result, structured };
}
