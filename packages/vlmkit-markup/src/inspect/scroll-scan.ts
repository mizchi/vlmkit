#!/usr/bin/env node
/**
 * Scroll region inventory — annotation-free scroll existence detection.
 *
 * `contract introspect` only sees scrollports that carry a
 * `data-scrollport` attribute. This tool walks every element's computed
 * overflow and scroll metrics and reports what *actually* scrolls (or
 * clips) on the page, with no markup cooperation required:
 *
 *   - real scroll containers: selector, axis, overflow amount, bbox —
 *     JSON output includes an `expectedScrollports` block that pastes
 *     straight into a UI Contract
 *   - unintended page-level horizontal scroll (the classic mobile
 *     regression), with the offending elements that stick out
 *   - `overflow: hidden` elements whose content overflows well past the
 *     box — cut-off-content suspects
 *   - declared-but-dead scrollports (overflow: auto/scroll, content fits)
 *   - nested same-axis scroll containers (scroll-inside-scroll)
 *
 * Deterministic: Playwright + computed style + scroll metrics. No VLM.
 *
 * Usage:
 *   vlmkit scan scroll <html-or-url>
 *   vlmkit scan scroll <html-or-url> --json
 */
import { resolve } from "node:path";
import { withAuthState } from "@mizchi/vlmkit-core/auth-state.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { type PageLoadOptions, navigatePage, navigationOptions } from "@mizchi/vlmkit-core/page-load.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { retuneNote, tierIssues } from "@mizchi/vlmkit-core/plugin/rule-prose.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { isUrlSource, sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";

import {
  analyzeScrollSamples,
  COLLECT_SCROLL_SCRIPT,
  type ScrollScanInput,
  type ScrollScanReport,
} from "./scroll-measurement.ts";

export * from "./scroll-measurement.ts";

export interface ScrollScanOptions extends PageLoadOptions {
  /**
   * Playwright storage-state file so gates can measure pages behind a
   * login. Falls back to VLMKIT_STORAGE_STATE. See auth-state.ts.
   */
  storageState?: string;
  source: string;
  html?: string;
  viewport?: { width: number; height: number };
  /** Hidden-content px below which overflow:hidden clipping is ignored (default 16). */
  clipThreshold?: number;
  /** Scrollable px below which a container is not counted as real (default 2). */
  minOverflow?: number;
  /** Cap for reported clipped elements / offenders (default 20). */
  maxFindings?: number;
}

export async function runScrollScan(options: ScrollScanOptions): Promise<ScrollScanReport> {
  const viewport = options.viewport ?? { width: 1280, height: 720 };
  return await withBrowser(async (browser) => {
    const page = await browser.newPage(withAuthState({ viewport }, options.storageState));
    if (options.html !== undefined) {
      await page.setContent(options.html, navigationOptions(options));
    } else {
      // file: URL navigation so relative stylesheets/scripts/images resolve —
      // setContent gives the document an about:blank base URL.
      const url = sourceToUrl(options.source);
      await navigatePage(page, url, options);
    }
    // A redirect here is almost always a login wall. Without this the gate
    // measured the login page and reported `status: ok` while naming the
    // requested URL as its source (measured 2026-08-02).
    const redirectNote = isUrlSource(options.source) ? describeRedirect(options.source, page.url()) : null;
    const collected = (await page.evaluate(COLLECT_SCROLL_SCRIPT)) as Omit<ScrollScanInput, "source">;
    await page.close();
    const report = analyzeScrollSamples({ source: options.source, ...collected }, options);
    // Pushed as a suspect ISSUE, not just printed: the status line is derived
    // from the issue list, so a note alone would have left `status: ok`.
    if (redirectNote) {
      report.issues.unshift({ kind: "redirected", severity: "suspect", message: redirectNote });
    }
    return report;
  });
}

export function formatScrollScanReport(report: ScrollScanReport, rules?: RuleView): string {
  const lines: string[] = [];
  const { shown, status, note } = tierIssues(report.issues, rules);
  lines.push(`${BOLD}${CYAN}vlmkit scan scroll${RESET}`);
  lines.push(`${DIM}source: ${report.source} (${report.page.viewportWidth}x${report.page.viewportHeight})${RESET}`);
  lines.push("");
  lines.push(`status: ${status}`);
  lines.push(
    `page: ${report.page.scrollWidth}x${report.page.scrollHeight} — horizontal overflow ${report.page.horizontalOverflow}px, vertical scroll ${report.page.verticalScroll}px`,
  );
  lines.push(
    `scroll containers: ${report.containers.length} (dead scrollports ${report.deadScrollports.length}, clipped ${report.clipped.length})`,
  );
  if (report.visuallyHidden > 0) {
    lines.push(
      `${DIM}  ${report.visuallyHidden} visually-hidden (sr-only) box(es) not reported as clipped — 2px or less on both axes, the shape check integrity exempts${RESET}`,
    );
  }
  if (report.containers.length > 0) {
    lines.push("");
    lines.push("Scroll containers:");
    for (const c of report.containers) {
      const amount =
        c.axis === "x"
          ? `${c.overflowAmountX}px`
          : c.axis === "y"
            ? `${c.overflowAmountY}px`
            : `${c.overflowAmountX}px/${c.overflowAmountY}px`;
      const attr = c.scrollportAttr !== undefined ? ` [data-scrollport="${c.scrollportAttr}"]` : "";
      const nested = c.nestedIn ? ` (nested in ${c.nestedIn})` : "";
      lines.push(
        `  - ${c.selector}: axis=${c.axis} overflow=${amount} box=(${c.bbox.x},${c.bbox.y}) ${c.bbox.width}x${c.bbox.height}${attr}${nested}`,
      );
    }
  }
  if (report.deadScrollports.length > 0) {
    lines.push("");
    lines.push("Dead scrollports (declared scrollable, content fits):");
    for (const d of report.deadScrollports.slice(0, 10)) {
      lines.push(`  - ${d.selector} (overflow: ${d.overflowX} ${d.overflowY})`);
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
    lines.push(`${GREEN}No scroll issues detected.${RESET}`);
  }
  // Under the rows when some survived, in place of the green line when none did — a page whose
  // only findings were turned off is not a page with no findings.
  if (note) {
    lines.push("");
    lines.push(`${DIM}${note}${RESET}`);
  }
  if (report.expectedScrollports.length > 0) {
    lines.push("");
    lines.push(
      `Contract hint: --json emits ${report.expectedScrollports.length} expectedScrollports entr${report.expectedScrollports.length === 1 ? "y" : "ies"} ready for a UI Contract.`,
    );
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `scan scroll` is declared in `../gates/scroll-scan.gate.ts` and driven by the core runner
 * (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument parsing,
 * `--json`, `--advisory`, the run ledger and the exit code.
 */
