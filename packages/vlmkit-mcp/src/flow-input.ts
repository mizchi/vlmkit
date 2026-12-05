import { z } from "zod";
import type { Flow, FlowViewport } from "@mizchi/vlmkit-markup/inspect/flow-steps.ts";

export const flowViewportSchema = z.object({ width: z.number(), height: z.number() });
const scrollPosition = { selector: z.string().optional(), top: z.number(), left: z.number().optional() };

export function withFlowViewport(flow: Flow, viewport?: FlowViewport): Flow {
  if (!viewport) return flow;
  if (flow.viewport && (flow.viewport.width !== viewport.width || flow.viewport.height !== viewport.height)) {
    throw new Error("viewport conflicts with flow.viewport");
  }
  return { ...flow, viewport };
}

export const flowAssertionSchema = z.discriminatedUnion("assert", [
  z.object({ assert: z.literal("attr"), selector: z.string(), name: z.string(), equals: z.string().nullable() }),
  z.object({ assert: z.literal("visible"), selector: z.string() }),
  z.object({ assert: z.literal("hidden"), selector: z.string() }),
  z.object({ assert: z.literal("focused"), selector: z.string() }),
  z.object({ assert: z.literal("text"), selector: z.string(), contains: z.string() }),
  z.object({ assert: z.literal("value"), selector: z.string(), equals: z.string() }),
  z.object({ assert: z.literal("scroll"), ...scrollPosition }),
  z.object({ assert: z.literal("count"), selector: z.string(), equals: z.number() }),
]);

export const flowSchema = z
  .object({
    viewport: flowViewportSchema.optional(),
    steps: z.array(
      z.object({
        label: z.string().optional(),
        do: z.discriminatedUnion("action", [
          z.object({ action: z.literal("click"), selector: z.string(), force: z.boolean().optional() }),
          z.object({ action: z.literal("press"), selector: z.string().optional(), key: z.string() }),
          z.object({ action: z.literal("fill"), selector: z.string(), value: z.string() }),
          z.object({ action: z.literal("type"), selector: z.string(), text: z.string() }),
          z.object({ action: z.literal("focus"), selector: z.string() }),
          z.object({ action: z.literal("hover"), selector: z.string() }),
          z.object({ action: z.literal("scroll"), ...scrollPosition }),
          z.object({ action: z.literal("wait"), ms: z.number() }),
        ]),
        expect: z.array(flowAssertionSchema).optional(),
        observe: z
          .object({
            boxes: z.array(z.string().trim().min(1).max(256)).max(16).optional(),
            screenshot: z.boolean().optional(),
          })
          .describe("Capture the first match of each CSS selector and/or a PNG after this action, in the same page.")
          .optional(),
      }),
    ),
  })
  .describe("The actions to run and the post-conditions to verify after each action.") satisfies z.ZodType<Flow>;
