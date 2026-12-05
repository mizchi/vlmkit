#!/usr/bin/env node
/**
 * Media-query boundary quickcheck.
 *
 * `scan breakpoints` discovers breakpoint values statically; this tool
 * *verifies* them. For every breakpoint B it renders the page at B−1, B,
 * and B+1 and checks the boundary invariant on discrete per-element
 * style properties:
 *
 *     value(B) must equal value(B−1) or value(B+1)
 *
 * A width belongs to exactly one media regime, so a property that
 * matches *neither* neighbor means the boundary is inconsistent — the
 * classic `max-width: 767px` + `min-width: 769px` off-by-one where
 * 768px gets neither rule (or both). Violations surface as:
 *
 *   - `boundary-spike`: a discrete property differs from both neighbors
 *     at exactly B
 *   - `boundary-gap`: an element is hidden (or visible) only at exactly B
 *   - `overflow-at-boundary`: the page scrolls horizontally at a sampled
 *     width — layout breaks right at the boundary
 *
 * Only discrete properties are compared (display, position,
 * flex-direction, grid track *count*, …) — continuous values like px
 * widths legitimately change at every viewport width in fluid layouts.
 *
 * Deterministic: Playwright + computed styles, resize without reload. No VLM.
 *
 * Usage:
 *   vlmkit check breakpoints <html-or-url>
 *   vlmkit check breakpoints <html-or-url> --breakpoints 768,1024 --json
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractBreakpoints } from "@mizchi/vlmkit-capture/viewport-discovery.ts";
import { withAuthState } from "@mizchi/vlmkit-core/auth-state.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { type PageLoadOptions, navigatePage, navigationOptions } from "@mizchi/vlmkit-core/page-load.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { retuneNote, tierIssues } from "@mizchi/vlmkit-core/plugin/rule-prose.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { isUrlSource, sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";

import {
  analyzeBoundary,
  collectStylesScript,
  collapseSweepOverflow,
  deriveBreakpointIssues,
  deriveSweepIssues,
  extractRangeSyntaxBreakpoints,
  type BreakpointCheckIssue,
  type BreakpointResult,
  type SweepResult,
  type WidthSample,
} from "./breakpoint-measurement.ts";

export * from "./breakpoint-measurement.ts";

export interface BreakpointCheckReport {
  source: string;
  breakpoints: BreakpointResult[];
  /** Breakpoint values that were checked. */
  checkedValues: number[];
  /** Cross-origin stylesheets whose rules were unreadable in-page: how many, and how many were recovered by fetching. */
  stylesheets?: { crossOrigin: number; fetched: number };
  /** Present when --sweep ran: continuous-width overflow fuzz results. */
  sweep?: SweepResult;
  issues: BreakpointCheckIssue[];
}

export interface BreakpointCheckOptions extends PageLoadOptions {
  /**
   * Playwright storage-state file so gates can measure pages behind a
   * login. Falls back to VLMKIT_STORAGE_STATE. See auth-state.ts.
   */
  storageState?: string;
  source: string;
  html?: string;
  /** Override discovered breakpoints (px values). */
  breakpoints?: number[];
  /** Viewport height for all renders (default 900). */
  height?: number;
  /** Max elements sampled per width (default 400). */
  maxElements?: number;
  /** Max breakpoints checked (default 8). */
  maxBreakpoints?: number;
  /** Also sweep the whole width range checking horizontal overflow only. */
  sweep?: boolean;
  /** Sweep step in px (default 25). */
  sweepStep?: number;
  /** Sweep range (defaults: 320 .. max(1280, largest breakpoint + 100)). */
  sweepMin?: number;
  sweepMax?: number;
}

const COLLECT_CSS_SCRIPT = `(() => {
  const chunks = [];
  const crossOriginHrefs = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      for (const rule of Array.from(rules)) chunks.push(rule.cssText || "");
    } catch {
      // Cross-origin stylesheet: CSSOM access throws. Report the href so
      // the caller can fetch the text out-of-band instead of silently
      // discovering zero breakpoints on CDN-hosted CSS.
      if (sheet.href) crossOriginHrefs.push(sheet.href);
    }
  }
  return { cssText: chunks.join("\\n"), crossOriginHrefs };
})()`;

export async function runBreakpointCheck(options: BreakpointCheckOptions): Promise<BreakpointCheckReport> {
  const height = options.height ?? 900;
  const maxElements = options.maxElements ?? 400;
  const maxBreakpoints = options.maxBreakpoints ?? 8;

  return await withBrowser(async (browser) => {
    const page = await browser.newPage(withAuthState({ viewport: { width: 1280, height } }, options.storageState));
    if (options.html !== undefined) {
      await page.setContent(options.html, navigationOptions(options));
    } else {
      // file: URL navigation so relative stylesheets resolve — setContent
      // gives the document an about:blank base URL and we'd analyze an
      // unstyled page.
      const url = sourceToUrl(options.source);
      await navigatePage(page, url, options);
    }

    // A redirect here is almost always a login wall. Without this the gate
    // measured the login page and reported `status: ok` while naming the
    // requested URL as its source (measured 2026-08-02).
    const redirectNote = isUrlSource(options.source) ? describeRedirect(options.source, page.url()) : null;

    let values: number[];
    let rawByValue = new Map<number, string[]>();
    let stylesheets: BreakpointCheckReport["stylesheets"];
    if (options.breakpoints && options.breakpoints.length > 0) {
      values = [...options.breakpoints];
    } else {
      // Collect CSS in-page so external local stylesheets count too.
      const collected = (await page.evaluate(COLLECT_CSS_SCRIPT)) as { cssText: string; crossOriginHrefs: string[] };
      let cssText = collected.cssText;
      // CSSOM refuses cross-origin rules; fetch those sheets out-of-band so
      // CDN-hosted responsive CSS still yields breakpoints. Chromium also
      // treats file:-linked stylesheets as cross-origin (unique file
      // origins), and Node fetch can't read file: URLs — go through the
      // filesystem for those.
      let fetched = 0;
      for (const href of collected.crossOriginHrefs.slice(0, 20)) {
        try {
          if (href.startsWith("file:")) {
            const { readFile } = await import("node:fs/promises");
            cssText += "\n" + (await readFile(fileURLToPath(href), "utf-8"));
          } else {
            const res = await fetch(href);
            if (!res.ok) continue;
            cssText += "\n" + (await res.text());
          }
          fetched++;
        } catch {
          // Unreachable sheet — surfaced via report.stylesheets below.
        }
      }
      if (collected.crossOriginHrefs.length > 0) {
        stylesheets = { crossOrigin: collected.crossOriginHrefs.length, fetched };
      }
      for (const bp of extractBreakpoints(cssText)) {
        const bucket = rawByValue.get(bp.value) ?? [];
        bucket.push(bp.raw);
        rawByValue.set(bp.value, bucket);
      }
      // Modern range syntax ((width >= 768px)) is invisible to the legacy
      // extractor; merge its boundaries in.
      for (const bp of extractRangeSyntaxBreakpoints(cssText)) {
        const bucket = rawByValue.get(bp.value) ?? [];
        if (!bucket.includes(bp.raw)) bucket.push(bp.raw);
        rawByValue.set(bp.value, bucket);
      }
      values = [...rawByValue.keys()];
    }
    values = [...new Set(values)]
      .filter((v) => Number.isFinite(v) && v > 2)
      .sort((a, b) => a - b)
      .slice(0, maxBreakpoints);

    // Sample every needed width once (adjacent breakpoints share B+1/B−1
    // widths only when 2px apart — dedupe regardless).
    const widths = [...new Set(values.flatMap((v) => [v - 1, v, v + 1]))].sort((a, b) => a - b);
    const samples = new Map<number, WidthSample>();
    for (const width of widths) {
      await page.setViewportSize({ width, height });
      // Media queries re-evaluate synchronously on resize; a settled rAF
      // keeps transition-mid states out of the sample.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const collected = (await page.evaluate(collectStylesScript(maxElements))) as Omit<WidthSample, "width">;
      samples.set(width, { width, ...collected });
    }

    // Continuous-width sweep: horizontal overflow only, so each width costs
    // one resize + one scalar read. Widths in the middle of a regime are
    // exactly what the declared B±1 checks can never render.
    let sweep: SweepResult | undefined;
    if (options.sweep) {
      const step = Math.max(5, options.sweepStep ?? 25);
      const min = options.sweepMin ?? 320;
      const max = options.sweepMax ?? Math.max(1280, (values[values.length - 1] ?? 0) + 100);
      const sweepSamples: { width: number; horizontalOverflow: number }[] = [];
      for (let width = min; width <= max; width += step) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const overflow = (await page.evaluate(
          "Math.max(0, document.documentElement.scrollWidth - window.innerWidth)",
        )) as number;
        sweepSamples.push({ width, horizontalOverflow: overflow });
      }
      sweep = {
        min,
        max,
        step,
        sampledWidths: sweepSamples.length,
        overflowRanges: collapseSweepOverflow(sweepSamples),
      };
    }
    await page.close();

    const results: BreakpointResult[] = values.map((value) => {
      const below = samples.get(value - 1)!;
      const at = samples.get(value)!;
      const above = samples.get(value + 1)!;
      const { spikes, gaps } = analyzeBoundary(below, at, above);
      return {
        value,
        raw: rawByValue.get(value) ?? [],
        samples: [below, at, above].map((s) => ({ width: s.width, horizontalOverflow: s.horizontalOverflow })),
        spikes,
        gaps,
      };
    });

    // A 2px gap between adjacent declared boundaries (max-width: 767px +
    // min-width: 769px) leaves the middle width in neither regime, and the
    // declared-value invariants cannot see it — the orphan width only ever
    // appears as a *neighbor* sample there. Check the midpoint as its own
    // synthetic boundary; every needed width is already sampled.
    for (let i = 0; i + 1 < values.length; i++) {
      const a = values[i]!;
      const b = values[i + 1]!;
      if (b - a !== 2) continue;
      const mid = a + 1;
      const below = samples.get(a)!;
      const at = samples.get(mid)!;
      const above = samples.get(b)!;
      const { spikes, gaps } = analyzeBoundary(below, at, above);
      if (spikes.length === 0 && gaps.length === 0) continue;
      results.push({
        value: mid,
        raw: [`synthetic midpoint between the ${a}px and ${b}px boundaries`],
        samples: [below, at, above].map((s) => ({ width: s.width, horizontalOverflow: s.horizontalOverflow })),
        spikes,
        gaps,
      });
    }

    return {
      source: options.source,
      breakpoints: results,
      checkedValues: values,
      ...(stylesheets ? { stylesheets } : {}),
      ...(sweep ? { sweep } : {}),
      issues: [
        // First, and suspect: the status line is derived from the issue list, so
        // a printed note alone would have left `status: ok` on a login page.
        ...(redirectNote ? [{ kind: "redirected" as const, severity: "suspect" as const, message: redirectNote }] : []),
        ...deriveBreakpointIssues(results),
        ...(sweep ? deriveSweepIssues(sweep) : []),
      ],
    };
  });
}

export function formatBreakpointCheckReport(report: BreakpointCheckReport, rules?: RuleView): string {
  const lines: string[] = [];
  const { shown, status, note } = tierIssues(report.issues, rules);
  lines.push(`${BOLD}${CYAN}vlmkit check breakpoints${RESET}`);
  lines.push(`${DIM}source: ${report.source}${RESET}`);
  lines.push("");
  lines.push(`status: ${status}`);
  // Before anything else, and before the sweep early-return below: a redirect
  // means every number under it describes a different page. Without this the
  // status flipped to `suspect` with no stated reason.
  // From `shown`, so `--rule redirected=off` — set by projects that redirect on purpose —
  // stops printing a red line the exit code no longer agrees with.
  for (const entry of shown.filter((e) => e.row.kind === "redirected")) {
    const icon = entry.tier === "suspect" ? `${RED}x` : `${YELLOW}!`;
    lines.push(`${icon} ${entry.row.message}${retuneNote(entry)}${RESET}`);
  }
  if (report.stylesheets && report.stylesheets.fetched < report.stylesheets.crossOrigin) {
    lines.push(
      `${YELLOW}note: ${report.stylesheets.crossOrigin - report.stylesheets.fetched} of ${report.stylesheets.crossOrigin} cross-origin stylesheet(s) could not be read — their breakpoints are not covered${RESET}`,
    );
  }
  if (report.sweep) {
    const s = report.sweep;
    const verdict =
      s.overflowRanges.length === 0
        ? `${GREEN}clean${RESET}`
        : `${YELLOW}${s.overflowRanges.length} overflow range(s)${RESET}`;
    lines.push(`width sweep: ${s.min}-${s.max}px step ${s.step} (${s.sampledWidths} widths) — ${verdict}`);
  }
  if (report.checkedValues.length === 0) {
    lines.push("breakpoints: none discovered — nothing to check (pass --breakpoints to force widths)");
    // `shown`, not `issues`: with the surviving rows empty there is nothing below this line
    // worth printing, and returning early on the raw count printed an empty `Issues:` heading.
    if (!report.sweep || shown.length === 0) {
      if (note) {
        lines.push("");
        lines.push(`${DIM}${note}${RESET}`);
      }
      return lines.join("\n");
    }
  } else {
    lines.push(`breakpoints checked: ${report.checkedValues.join(", ")}px (each at B-1 / B / B+1)`);
  }
  lines.push("");
  for (const bp of report.breakpoints) {
    const overflowNote = bp.samples.some((s) => s.horizontalOverflow > 1)
      ? ` overflow:${bp.samples.map((s) => `${s.horizontalOverflow}`).join("/")}px`
      : "";
    const verdict =
      bp.spikes.length === 0 && bp.gaps.length === 0 && !overflowNote
        ? `${GREEN}clean${RESET}`
        : `${bp.spikes.length} spike(s), ${bp.gaps.length} gap(s)${overflowNote}`;
    const raw =
      bp.raw.length > 0 ? ` ${DIM}${bp.raw[0]}${bp.raw.length > 1 ? ` +${bp.raw.length - 1}` : ""}${RESET}` : "";
    lines.push(`  ${bp.value}px: ${verdict}${raw}`);
  }
  if (shown.length > 0) {
    lines.push("");
    lines.push("Issues:");
    for (const entry of shown.slice(0, 30)) {
      const issue = entry.row;
      const icon = entry.tier === "suspect" ? `${RED}x${RESET}` : `${YELLOW}!${RESET}`;
      const selector = issue.selector ? ` ${issue.selector}` : "";
      lines.push(`  ${icon} ${issue.kind}${selector}: ${issue.message}${retuneNote(entry)}`);
    }
    if (shown.length > 30) lines.push(`  … ${shown.length - 30} more (use --json for all)`);
  } else if (note === undefined) {
    lines.push("");
    lines.push(`${GREEN}All boundaries consistent.${RESET}`);
  }
  if (note) {
    lines.push("");
    lines.push(`${DIM}${note}${RESET}`);
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check breakpoints` is declared in `../gates/breakpoints.gate.ts` and driven by the core
 * runner (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument
 * parsing, `--json`, `--advisory`, the run ledger and the exit code.
 */
