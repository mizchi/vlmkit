#!/usr/bin/env node
/**
 * CSS motion detector.
 *
 * This does not judge animation correctness frame-by-frame. It samples
 * CSSOM motion declarations and reports whether active animations /
 * transitions exist, whether animations are running or paused, and
 * whether author CSS declares a reduced-motion fallback.
 *
 * For rendered-frame evaluation (visible effect, motion bbox, settle
 * time, behavioral reduced-motion parity) use `vlmkit check animation`
 * (`@mizchi/vlmkit-animation-eval`).
 *
 * Usage:
 *   vlmkit check motion <html-or-url>
 *   vlmkit check motion <html-or-url> --json
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { retuneNote, tierIssues } from "@mizchi/vlmkit-core/plugin/rule-prose.ts";
import { type PageLoadOptions, navigatePage, navigationOptions } from "@mizchi/vlmkit-core/page-load.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";

import {
  analyzeMotionSamples,
  motionMeasurementScript,
  type MotionDetectionReport,
  type MotionMeasurement,
} from "./motion-measurement.ts";

export {
  analyzeMotionSamples,
  parseCssTimeList,
  type MotionComputedSample,
  type MotionDetectionInput,
  type MotionDetectionReport,
  type MotionIssue,
  type MotionIssueKind,
} from "./motion-measurement.ts";

export interface MotionDetectionOptions extends PageLoadOptions {
  source: string;
  html?: string;
  maxSamples?: number;
  viewport?: { width: number; height: number };
}

export async function runMotionDetection(options: MotionDetectionOptions): Promise<MotionDetectionReport> {
  const viewport = options.viewport ?? { width: 1280, height: 720 };
  const maxSamples = options.maxSamples ?? 100;
  return await withBrowser(async (browser) => {
    const page = await browser.newPage({ viewport });
    if (options.html !== undefined) {
      await page.setContent(options.html, navigationOptions(options));
    } else {
      // file: URL navigation so relative stylesheets resolve — setContent
      // gives the document an about:blank base URL (same fix as the other
      // page-loading checks).
      const url = sourceToUrl(options.source);
      await navigatePage(page, url, options);
    }

    const result = await page.evaluate<MotionMeasurement>(motionMeasurementScript(maxSamples));

    // Fetch what the page was not allowed to read. `page.request` is the browser
    // context's own client, so it is not bound by the document's opaque origin;
    // a `file:` URL is read from disk, which `fetch()` inside the page cannot do
    // either.
    const recovered: string[] = [];
    const stillUnreadable: string[] = [];
    for (const href of result.unreadable) {
      try {
        if (href.startsWith("file://")) {
          recovered.push(await readFile(fileURLToPath(href), "utf8"));
        } else {
          const response = await page.request.get(href);
          if (!response.ok()) throw new Error(`HTTP ${response.status()}`);
          recovered.push(await response.text());
        }
      } catch {
        stillUnreadable.push(href);
      }
    }
    await page.close();
    return analyzeMotionSamples({
      source: options.source,
      cssText: [result.cssText, ...recovered].join("\n"),
      unreadableStylesheets: stillUnreadable,
      samples: result.samples,
    });
  });
}

export function formatMotionDetectionReport(report: MotionDetectionReport, rules?: RuleView): string {
  const lines: string[] = [];
  const { shown, status, note } = tierIssues(report.issues, rules);
  lines.push(`${BOLD}${CYAN}vlmkit check motion${RESET}`);
  lines.push(`${DIM}source: ${report.source}${RESET}`);
  lines.push("");
  lines.push(`status: ${status}`);
  lines.push(`samples: ${report.sampleCount}`);
  lines.push(`active animations: ${report.activeAnimationCount}`);
  lines.push(`active transitions: ${report.activeTransitionCount}`);
  lines.push(`running animations: ${report.runningAnimationCount}`);
  lines.push(`paused animations: ${report.pausedAnimationCount}`);
  lines.push(`reduced-motion rule: ${report.hasReducedMotionRule ? "yes" : "no"}`);
  if (report.samples.length > 0) {
    lines.push("");
    lines.push("Motion samples:");
    for (const sample of report.samples.slice(0, 20)) {
      lines.push(
        `  - ${sample.selector}: animation=${sample.animationName} ${sample.animationDuration} ${sample.animationPlayState}${sample.animationTimeline ? ` on ${sample.animationTimeline}` : ""}; transition=${sample.transitionProperty} ${sample.transitionDuration}` +
          (sample.gradientBackground &&
          sample.transitionProperty.split(",").some((p) => /^(background|background-image)$/.test(p.trim()))
            ? " (over a gradient, which does not interpolate: it steps — check animation's discrete-transition)"
            : ""),
      );
    }
  }
  if (shown.length > 0) {
    lines.push("");
    lines.push("Issues:");
    for (const entry of shown) {
      const issue = entry.row;
      const icon = entry.tier === "suspect" ? `${RED}x${RESET}` : `${YELLOW}!${RESET}`;
      const selector = issue.selector ? ` ${issue.selector}` : "";
      lines.push(`  ${icon} ${issue.kind}${selector}: ${issue.message}${retuneNote(entry)}`);
    }
  } else if (note === undefined) {
    lines.push("");
    lines.push(`${GREEN}No motion issues detected.${RESET}`);
  }
  if (note) {
    lines.push("");
    lines.push(`${DIM}${note}${RESET}`);
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check motion` is declared in `../gates/motion.gate.ts` and driven by the core
 * runner (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument
 * parsing, `--json`, `--advisory`, the run ledger and the exit code.
 */
