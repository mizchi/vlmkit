import { mergeStaticFindings } from "@mizchi/vlmkit-judge/css-static.ts";
import {
  analyzeStaticInput,
  joinStyleSheets,
  LOADED_IMAGES_JS,
  RENDERED_HTML_JS,
  type StyleSheetText,
} from "@mizchi/vlmkit-markup/inspect/veriss-bridge.ts";
import { analyzeHTML } from "veriss/html";
import { analyzeResetMatrix, resets as verissResets, type MatrixUA } from "veriss/reset-matrix";
import { z } from "zod";

const MAX_SOURCE_SIZE = 1_000_000;
const MAX_SHEETS = 64;

// Use authored text rather than CSSOM serialization, which has already dropped invalid declarations.
export const COLLECT_VERISS_INPUT = `(() => {
  const omitted = [];
  const sheets = [];
  let inlineCount = 0;
  let size = 0;
  for (const element of document.querySelectorAll('style, link[rel~="stylesheet" i]')) {
    if (element.disabled || element.sheet?.disabled) continue;
    const type = element.getAttribute("type")?.trim().toLowerCase();
    if (type && type !== "text/css") continue;
    if (sheets.length >= ${MAX_SHEETS}) return { skipped: "Too many stylesheets for Veriss" };
    const medium = element.getAttribute("media")?.trim();
    const media = medium && medium.toLowerCase() !== "all" ? medium : undefined;
    if (element.localName === "link") {
      if (element.relList.contains("alternate") && !element.sheet) continue;
      if (element.sheet) sheets.push({ href: element.href, media });
      else omitted.push(element.href);
    } else {
      const sheet = element.id ? "style#" + element.id : "style[" + (++inlineCount) + "]";
      const text = element.textContent || "";
      if (!text.trim() && element.sheet?.cssRules?.length) {
        omitted.push(sheet + " (CSSOM-inserted rules)");
        continue;
      }
      size += text.length;
      if (size > ${MAX_SOURCE_SIZE}) return { skipped: "Inline CSS exceeds the Veriss input limit" };
      sheets.push({ sheet, text, media });
    }
  }
  if (document.adoptedStyleSheets?.length) omitted.push("document.adoptedStyleSheets");
  if (omitted.length) return { omitted: omitted.slice(0, ${MAX_SHEETS}) };
  const html = ${RENDERED_HTML_JS};
  if (html.length > ${MAX_SOURCE_SIZE}) return { skipped: "Rendered DOM exceeds the Veriss input limit" };
  return { html, sheets, omitted, images: ${LOADED_IMAGES_JS} };
})()`;

const omittedSchema = z.array(z.string()).max(MAX_SHEETS);
const media = z.string().optional();
const captureSchema = z.union([
  z.object({ skipped: z.string() }),
  z.object({
    html: z.string().max(MAX_SOURCE_SIZE),
    sheets: z
      .array(
        z.union([
          z.object({ sheet: z.string(), text: z.string().max(MAX_SOURCE_SIZE), media }),
          z.object({ href: z.url().max(2048), media }),
        ]),
      )
      .max(MAX_SHEETS),
    images: z.record(z.string(), z.object({ width: z.number().positive(), height: z.number().positive() })),
    omitted: omittedSchema,
  }),
  z.object({ omitted: omittedSchema.min(1) }),
]);

async function readStylesheet(url: URL, remaining: number, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { redirect: "error", headers: { accept: "text/css" }, signal });
  if (
    !response.ok ||
    !response.body ||
    response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "text/css"
  ) {
    await response.body?.cancel();
    throw new Error(`could not read CSS (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let css = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return css + decoder.decode();
      bytes += value.byteLength;
      if (bytes > remaining) {
        await reader.cancel();
        throw new Error("CSS exceeds the Veriss input limit");
      }
      css += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

type UnavailableInput = { skipped: string; omitted?: string[] };
type StylesheetOptions = { source: string; resourceOrigins: ReadonlySet<string>; timeout?: number };

export async function readVerissInput(capture: unknown, { source, resourceOrigins, timeout }: StylesheetOptions) {
  const evidence = captureSchema.parse(capture);
  const unavailable = (skipped: string, omitted?: string[]): UnavailableInput => ({ skipped, omitted });
  if ("skipped" in evidence) return unavailable(evidence.skipped);
  if (evidence.omitted.length || !("html" in evidence)) {
    return unavailable("Some stylesheets are unavailable; the author cascade is incomplete", evidence.omitted);
  }
  const { html, images } = evidence;
  const origin = new URL(source).origin;
  const styles: StyleSheetText[] = [];
  const fetched = new Map<string, string>();
  const signal = AbortSignal.timeout(timeout ?? 15_000);
  let size = 0;
  for (const sheet of evidence.sheets) {
    const label = "href" in sheet ? sheet.href : sheet.sheet;
    try {
      let css: string;
      if ("href" in sheet) {
        const url = new URL(sheet.href);
        if (
          url.protocol !== "https:" ||
          url.username ||
          url.password ||
          (url.origin !== origin && !resourceOrigins.has(url.origin))
        ) {
          return unavailable("A stylesheet is outside the configured HTTPS origins", [label]);
        }
        url.hash = "";
        css = fetched.get(url.href) ?? (await readStylesheet(url, MAX_SOURCE_SIZE - size, signal));
        fetched.set(url.href, css);
      } else {
        css = sheet.text;
      }
      size += css.length + (sheet.media?.length ?? 0) + 16;
      if (size > MAX_SOURCE_SIZE) return unavailable("CSS exceeds the Veriss input limit", [label]);
      styles.push({ sheet: label, text: css, media: sheet.media, firstFileLine: 1 });
    } catch (error) {
      return unavailable(error instanceof Error ? error.message : "Could not read stylesheet", [label]);
    }
  }
  return { html, images, ...joinStyleSheets(styles) };
}

function notJudged({ skipped, omitted }: UnavailableInput) {
  return {
    report: {
      engine: "veriss",
      verdict: "not-judged",
      static: { skipped },
      findings: [],
      ...(omitted?.length ? { omitted } : {}),
    },
    failed: true,
  };
}

export async function checkVeriss(capture: unknown, height: number, options: StylesheetOptions) {
  const input = await readVerissInput(capture, options);
  if ("skipped" in input) return notJudged(input);
  const result = analyzeStaticInput(analyzeHTML, input, height, { includeLayoutChecks: true });
  if ("skipped" in result) return notJudged(result);
  const { report, analysis } = result;
  return {
    report: {
      engine: "veriss",
      verdict: analysis.status,
      static: report,
      findings: mergeStaticFindings([], report.warnings, report.sheets),
      scope: analysis.scope,
      diagnostics: analysis.diagnostics,
      integrity: analysis.integrity,
      accessibility: analysis.accessibility,
    },
    failed: analysis.status === "violated" || analysis.diagnostics.some((issue) => issue.severity === "error"),
  };
}

export async function checkVerissReset(
  capture: unknown,
  options: StylesheetOptions & { widths: number[]; height: number; uas?: MatrixUA[]; resets?: string[] },
) {
  const { source, widths, height } = options;
  const context = { source, widths, height, coverage: "veriss-model" } as const;
  const uas = [...new Set<MatrixUA>(options.uas ?? ["chromium", "firefox", "webkit"])];
  const resets = [...new Set(options.resets ?? verissResets.map(({ id }) => id))];
  const knownResets = verissResets.map(({ id }) => id);
  for (const reset of resets) {
    if (!knownResets.includes(reset)) throw new Error(`Unknown reset ${reset}; use ${knownResets.join(", ")}`);
  }
  if (widths.length * uas.length * resets.length > 42) {
    throw new Error("Choose at most 42 width × UA × reset combinations per call");
  }
  const input = await readVerissInput(capture, options);
  if ("skipped" in input) {
    const result = notJudged(input);
    return { ...result, report: { ...context, ...result.report } };
  }
  const matrices = widths.map((width) => {
    const layoutOptions = {
      viewport: { min: width, max: width, height: { min: height, max: height } },
      images: input.images,
      shorthandConflicts: "warning",
      integrity: true,
    } as const;
    const matrix = analyzeResetMatrix({ html: input.html, css: input.css }, { uas, resets, ...layoutOptions });
    const { branches, ...summary } = matrix;
    // Each full model includes its entire box tree. Keep diagnostics and branch comparisons.
    return {
      ...summary,
      width,
      branches: branches.map(({ id, ua, reset, status, findings, unknowns }) => ({
        id,
        ua,
        reset,
        status,
        findings,
        unknowns,
      })),
    };
  });
  const verdict = matrices.some(({ status }) => status === "violated")
    ? "violated"
    : matrices.some(({ status }) => status === "unknown")
      ? "unknown"
      : "verified";
  return { report: { ...context, engine: "veriss", verdict, matrices }, failed: verdict === "violated" };
}
