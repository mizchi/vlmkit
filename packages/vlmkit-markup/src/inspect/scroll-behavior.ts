#!/usr/bin/env node
/**
 * Scroll *behavior* verification — the complement of `scan scroll`.
 *
 * `scan scroll` proves scroll containers exist; nothing verified what
 * happens DURING scrolling. This drives the page (and its snap
 * containers) programmatically and checks:
 *
 *   - `position: fixed` elements keep their viewport-relative bbox while
 *     the page scrolls (`fixed-drifts`, suspect)
 *   - `position: sticky` elements that the scroll has engaged actually
 *     stick at their computed `top` offset (`sticky-not-sticking`,
 *     suspect); sticky elements the scroll never reaches are inventory
 *     only
 *   - `scroll-snap-type` containers, after a partial programmatic scroll
 *     and settle, land aligned to some child's snap edge
 *     (`snap-not-snapping`, warn)
 *
 * Page-level sticky/fixed only in v1 — sticky inside nested scrollers is
 * inventoried but not driven. Deterministic: DOM metrics only, no VLM.
 *
 * CLI:
 *   vlmkit check scroll <html-or-url> [--json]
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
  analyzeScrollBehavior,
  scrollBehaviorScript,
  type ScrollBehaviorInput,
  type ScrollBehaviorReport,
} from "./scroll-behavior-measurement.ts";

export {
  analyzeScrollBehavior,
  type ScrollBehaviorInput,
  type ScrollBehaviorIssue,
  type ScrollBehaviorIssueKind,
  type ScrollBehaviorReport,
  type SnapSample,
  type StickyFixedSample,
} from "./scroll-behavior-measurement.ts";

export interface ScrollBehaviorOptions extends PageLoadOptions {
  /**
   * Playwright storage-state file so gates can measure pages behind a
   * login. Falls back to VLMKIT_STORAGE_STATE. See auth-state.ts.
   */
  storageState?: string;
  source: string;
  html?: string;
  viewport?: { width: number; height: number };
  /** Tolerance in px for fixed/sticky position checks (default 2). */
  tolerance?: number;
  /** Tolerance in px for snap alignment (default 3). */
  snapTolerance?: number;
  /** Max elements per category (default 20). */
  maxElements?: number;
}

export async function runScrollBehavior(options: ScrollBehaviorOptions): Promise<ScrollBehaviorReport> {
  const viewport = options.viewport ?? { width: 1280, height: 720 };
  return await withBrowser(async (browser) => {
    const page = await browser.newPage(withAuthState({ viewport }, options.storageState));
    if (options.html !== undefined) {
      await page.setContent(options.html, navigationOptions(options));
    } else {
      const url = sourceToUrl(options.source);
      await navigatePage(page, url, options);
    }
    // A redirect here is almost always a login wall. Without this the gate
    // measured the login page and reported `status: ok` while naming the
    // requested URL as its source (measured 2026-08-02).
    const redirectNote = isUrlSource(options.source) ? describeRedirect(options.source, page.url()) : null;
    const collected = (await page.evaluate(scrollBehaviorScript(options.maxElements ?? 20))) as Omit<
      ScrollBehaviorInput,
      "source"
    >;
    await page.close();
    const report = analyzeScrollBehavior({ source: options.source, ...collected }, options);
    // Pushed as a suspect ISSUE, not just printed: the status line is derived
    // from the issue list, so a note alone would have left `status: ok`.
    if (redirectNote) {
      report.issues.unshift({ kind: "redirected", severity: "suspect", selector: "", message: redirectNote });
    }
    // No ledger append here — `scrollGate.ledger` writes the row. This one
    // used the same `tool: "check-scroll"` name as the gate's, so a run left
    // two indistinguishable entries and any count over the ledger doubled.
    return report;
  });
}

export function formatScrollBehaviorReport(report: ScrollBehaviorReport, rules?: RuleView): string {
  const lines: string[] = [];
  const { shown, status, note } = tierIssues(report.issues, rules);
  lines.push(`${BOLD}${CYAN}vlmkit check scroll${RESET}`);
  lines.push(`${DIM}source: ${report.source}${RESET}`);
  lines.push("");
  lines.push(`status: ${status}`);
  lines.push(`page scrolled: ${report.pageScrolled}px`);
  lines.push(
    `sticky/fixed elements: ${report.stickyFixed.length} (sticky engaged by the scroll: ${report.engagedSticky})`,
  );
  lines.push(`snap containers driven: ${report.snaps.length}`);
  if (report.stickyFixed.length > 0) {
    lines.push("");
    lines.push("Sticky / fixed:");
    for (const s of report.stickyFixed) {
      lines.push(
        `  - ${s.selector}: ${s.position}${s.stickyTopPx !== null ? ` top=${s.stickyTopPx}px` : ""} viewport y ${s.before.y} -> ${s.after.y}`,
      );
    }
  }
  if (report.snaps.length > 0) {
    lines.push("");
    lines.push("Snap containers:");
    for (const s of report.snaps) {
      lines.push(
        `  - ${s.selector}: ${s.axis} ${s.strictness}, settled at ${s.settledOffset}px (${s.childCount} snap-aligned children)`,
      );
    }
  }
  if (shown.length > 0) {
    lines.push("");
    lines.push("Issues:");
    for (const entry of shown) {
      const issue = entry.row;
      const icon = entry.tier === "suspect" ? `${RED}x${RESET}` : `${YELLOW}!${RESET}`;
      lines.push(`  ${icon} ${issue.kind} ${issue.selector}: ${issue.message}${retuneNote(entry)}`);
    }
  } else if (note === undefined) {
    lines.push("");
    lines.push(`${GREEN}No scroll-behavior issues detected.${RESET}`);
  }
  if (note) {
    lines.push("");
    lines.push(`${DIM}${note}${RESET}`);
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check scroll` is declared in `../gates/scroll.gate.ts` and driven by the core
 * runner (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument
 * parsing, `--json`, `--advisory`, the run ledger and the exit code.
 */
