import { decodePngBuffer } from "@mizchi/vlmkit-core/png-decode.ts";
import { parseA11yTree } from "@mizchi/vlmkit-judge/a11y-tree.ts";
import { judgeA11yTree } from "@mizchi/vlmkit-markup/a11y-tree/tree-measurement.ts";
import { analyzeAssetPng } from "@mizchi/vlmkit-markup/asset/asset-check.ts";
import {
  buildPairImage,
  measureRegionDelta,
  parseRegionSpec,
} from "@mizchi/vlmkit-markup/inspect/region-measurement.ts";
import { extractPaletteFromRgba } from "@mizchi/vlmkit-markup/style/palette-extract.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { PNG } from "pngjs";
import { z } from "zod";
import { pageFields, reply } from "./kitesurf-static.ts";
import { workerTouchPolicy } from "./kitesurf-touch.ts";

const MAX_PNG_PIXELS = 2_000_000;
const MAX_BYTES = 4 * 1024 * 1024;
const dimension = z.number().int().min(1).max(4096);
const artifactUrl = z.url().max(2048);
type Capture = (url: string, viewport: { width: number; height: number }) => Promise<Buffer>;

async function readArtifact(url: string, mediaType: string, maxBytes = MAX_BYTES): Promise<Buffer> {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { accept: mediaType },
  });
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (!response.ok || !response.body || type !== mediaType) {
    await response.body?.cancel();
    throw new Error(`Expected ${mediaType} (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel();
        throw new Error(`Artifact is larger than ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

async function readPng(url: string) {
  const data = await readArtifact(url, "image/png");
  if (data.length < 33 || data.readUInt32BE(16) * data.readUInt32BE(20) > MAX_PNG_PIXELS) {
    throw new Error(`PNG is truncated or exceeds ${MAX_PNG_PIXELS} pixels`);
  }
  return decodePngBuffer(data);
}

export function registerKitesurfArtifacts(
  server: McpServer,
  checkedUrl: (url: string) => string,
  capture: Capture,
): void {
  server.registerTool(
    "check_asset",
    {
      description:
        "Check an allowed PNG URL for size, aspect ratio, transparency, occupancy, contrast and optional palette harmony.",
      inputSchema: z.strictObject({
        source: artifactUrl,
        slot: z.object({ w: dimension, h: dimension }).optional(),
        expectTransparent: z.boolean().optional(),
        againstBg: z
          .string()
          .regex(/^#?[0-9a-f]{6}$/i)
          .optional(),
        pagePalette: artifactUrl.optional().describe("Reference palette PNG on the configured HTTPS origin."),
      }),
    },
    async ({ source, pagePalette, ...options }) => {
      const url = checkedUrl(source);
      const paletteUrl = pagePalette ? checkedUrl(pagePalette) : undefined;
      const [asset, reference] = await Promise.all([readPng(url), paletteUrl && readPng(paletteUrl)]);
      const report = analyzeAssetPng(asset, {
        ...options,
        source,
        pagePalette: reference
          ? extractPaletteFromRgba(reference.data, reference.width, reference.height, { topK: 24, minShare: 0.001 })
          : undefined,
      });
      return reply(
        "check_asset",
        { ...report },
        report.issues.some(({ severity }) => severity === "suspect"),
      );
    },
  );
  server.registerTool(
    "check_equivalence",
    {
      description: "Measure pixel deltas against an allowed target PNG URL and return region pairs for review.",
      inputSchema: z.strictObject({
        source: artifactUrl,
        target: artifactUrl,
        regions: z
          .array(
            z.union([
              z.string().max(100),
              z.strictObject({
                left: z.number().int().min(0),
                top: z.number().int().min(0),
                width: dimension,
                height: dimension,
              }),
            ]),
          )
          .min(1)
          .max(8),
        sourceIsPng: z.boolean().default(false),
      }),
    },
    async ({ source, target, regions, sourceIsPng }) => {
      const sourceUrl = checkedUrl(source);
      const expected = await readPng(checkedUrl(target));
      const { width, height } = expected;
      const selected = regions.map((region) => (typeof region === "string" ? parseRegionSpec(region) : region));
      for (const region of selected) {
        if (
          region.left < 0 ||
          region.top < 0 ||
          region.width < 1 ||
          region.height < 1 ||
          region.left + region.width > width ||
          region.top + region.height > height
        ) {
          throw new Error("Every region must fit inside the target image");
        }
      }
      if (selected.reduce((sum, { width, height }) => sum + width * height, 0) > 500_000) {
        throw new Error("The requested regions exceed 500,000 total pixels");
      }
      const actual = sourceIsPng
        ? await readPng(sourceUrl)
        : decodePngBuffer(await capture(sourceUrl, pageFields.viewport.parse({ width, height })));
      if (actual.width !== width || actual.height !== height)
        throw new Error("The source and target have different dimensions");
      const verdicts = selected.map((region) => ({
        region,
        measuredDelta: measureRegionDelta(actual, expected, region),
        outcome: "pending-review",
      }));
      return {
        content: [
          { type: "text" as const, text: "check_equivalence: region pairs ready for review" },
          ...selected.map((region) => ({
            type: "image" as const,
            mimeType: "image/png",
            data: PNG.sync.write(buildPairImage(actual, expected, region)).toString("base64"),
          })),
        ],
        structuredContent: { source, target, verdicts },
        isError: false,
      };
    },
  );
  server.registerTool(
    "check_a11y_tree",
    {
      description:
        "Audit a vlmkit-a11y/1 JSON tree and optional PNG frame from allowed URLs with the CLI's pure judges.",
      inputSchema: z.strictObject({
        source: artifactUrl,
        image: artifactUrl.optional(),
        level: z.enum(["AA", "AAA"]).optional(),
        allow: z.array(z.string()).max(50).optional(),
      }),
    },
    async ({ source, image, ...options }) => {
      const url = checkedUrl(source);
      if (image) checkedUrl(image);
      const tree = parseA11yTree((await readArtifact(url, "application/json", 512 * 1024)).toString("utf8"));
      if (tree.nodes.length > 800) throw new Error("Accessibility trees are limited to 800 nodes");
      const framePath = image ?? (tree.frame ? checkedUrl(new URL(tree.frame, url).href) : null);
      const frame = framePath ? await readPng(checkedUrl(framePath)) : undefined;
      const report = judgeA11yTree(tree, { ...options, source, framePath, frame }, workerTouchPolicy);
      return reply(
        "check_a11y_tree",
        { ...report },
        report.unlabelled.length > 0 ||
          report.unreachable.length > 0 ||
          (report.contrast?.failures.length ?? 0) > 0 ||
          report.touch.failures.length > 0,
      );
    },
  );
}
