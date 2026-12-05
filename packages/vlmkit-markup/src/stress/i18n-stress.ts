#!/usr/bin/env node
/**
 * i18n / variable-length text stress test.
 *
 * Catches "your button is fine for English but overflows in German"
 * — a class of bug the agent can't see at design time because they
 * write CSS against the English copy.
 *
 * Approach: inflate every visible text node by a configurable factor
 * (default 1.4 — between French and German typical expansion), then
 * compare per-element layout before vs after. An element "overflows"
 * if:
 *   - its `scrollWidth > clientWidth` (horizontal overflow), or
 *   - its rendered height grew by more than a threshold (wrap into
 *     extra lines), or
 *   - its right edge extends beyond its parent's right edge.
 *
 * No translation dictionary required — the inflator is a synthetic
 * `word → word + 'X'×k` that preserves whitespace and word boundaries
 * so wrap behavior is exercised the same way real long-text would
 * exercise it.
 *
 * Usage:
 *   vlmkit stress i18n <html> [--inflate 1.4]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page } from "playwright";
import { DIM, RESET, GREEN, RED, YELLOW, BOLD, CYAN } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { applyRuleTiers, hiddenByRuleNote } from "@mizchi/vlmkit-core/plugin/rule-tier.ts";
import { handleCliError } from "@mizchi/vlmkit-core/cli-error.ts";
import { type PageLoadOptions, pickPageLoad } from "@mizchi/vlmkit-core/page-load.ts";
import { openSource, resolveSource } from "@mizchi/vlmkit-core/page-open.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";

import {
  INFLATE_SCRIPT,
  SAMPLE_SCRIPT,
  judgeInflatedText,
  type ElementSample,
  type OverflowingElement,
} from "./i18n-measurement.ts";
export type { OverflowingElement } from "./i18n-measurement.ts";

export interface I18nStressOptions extends PageLoadOptions {
  htmlPath: string;
  outputDir: string;
  reportPath?: string;
  /** Word-length inflation factor. Default 1.4. */
  inflateFactor?: number;
  viewport?: { width: number; height: number };
  /** Min height delta % to count as "wrap induced". Default 0.15 (15%). */
  wrapThreshold?: number;
  /**
   * Suppress the human-readable console block. Set by `--json`: the console
   * output caps its list, so mixing it into stdout ahead of the JSON left
   * `--json` unparseable — while the truncation notice pointed the reader at
   * exactly that stream.
   */
  quiet?: boolean;
}

export interface I18nStressReport {
  html: string;
  inflateFactor: number;
  beforeScreenshot: string;
  afterScreenshot: string;
  overflowing: OverflowingElement[];
  totalInspected: number;
  reportPath: string;
}

export async function runI18nStress(options: I18nStressOptions): Promise<I18nStressReport> {
  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true });
  // A URL is a valid source now that loading goes through `openSource`;
  // `resolve()` would have turned it into `<cwd>/http:/host/page.html`.
  const htmlPath = resolveSource(options.htmlPath);
  const inflateFactor = options.inflateFactor ?? 1.4;
  const viewport = options.viewport ?? { width: 1280, height: 900 };
  const wrapThreshold = options.wrapThreshold ?? 0.15;

  return await withBrowser(async (browser) => {
    // Navigate: inflating text on an unstyled document measured a layout that
    // does not exist (card height 21->86 unstyled vs 95->185 styled).
    const { page } = await openSource(browser, htmlPath, { viewport, settleMs: 0, ...pickPageLoad(options) });
    await page.addStyleTag({
      content: `*, *::before, *::after { transition: none !important; animation: none !important; }`,
    });

    const beforeScreenshot = join(outputDir, "before.png");
    await page.screenshot({ path: beforeScreenshot, fullPage: false });
    const before = (await page.evaluate(SAMPLE_SCRIPT)) as ElementSample[];

    // Inflate every text node and re-sample.
    await page.evaluate(`(${INFLATE_SCRIPT})(${inflateFactor});`);
    // Allow layout to settle.
    await page.waitForLoadState("networkidle").catch(() => {});

    const afterScreenshot = join(outputDir, "after.png");
    await page.screenshot({ path: afterScreenshot, fullPage: false });
    const after = (await page.evaluate(SAMPLE_SCRIPT)) as ElementSample[];

    await page.close();

    const filtered = judgeInflatedText(before, after, wrapThreshold);

    const reportPath = options.reportPath ?? join(outputDir, "report.md");
    const md = renderReport({
      html: htmlPath,
      inflateFactor,
      beforeScreenshot,
      afterScreenshot,
      overflowing: filtered,
      totalInspected: before.length,
    });
    await writeFile(reportPath, md);

    return {
      html: htmlPath,
      inflateFactor,
      beforeScreenshot,
      afterScreenshot,
      overflowing: filtered,
      totalInspected: before.length,
      reportPath,
    };
  });
}

/**
 * Terminal summary, extracted from the `!options.quiet` block inside
 * `runI18nStress`. A gate's `run` must not print — the core runner owns output.
 */
export function formatI18nStressReport(report: I18nStressReport, rules?: RuleView): string {
  const lines: string[] = [];
  lines.push(`  ${BOLD}${CYAN}vlmkit stress i18n${RESET}`);
  lines.push(`  ${DIM}html: ${report.html}  inflate: ${report.inflateFactor}x${RESET}`);
  // `vertical-wrap` is the rule most often turned off on this gate — text is supposed to
  // wrap — and turning it off used to leave every wrap row printed under a red ✗.
  const { shown, hiddenByRule } = applyRuleTiers(
    report.overflowing,
    (o) => ({ rule: o.kind, emitted: o.kind === "vertical-wrap" ? "warn" : "suspect" }),
    rules,
  );
  const icon =
    shown.length === 0
      ? `${GREEN}✓${RESET}`
      : shown.some((s) => s.tier === "suspect")
        ? `${RED}✗${RESET}`
        : shown.some((s) => s.tier === "warn")
          ? `${YELLOW}!${RESET}`
          : `${DIM}i${RESET}`;
  lines.push(`  ${icon} ${shown.length} overflow / wrap issue(s) across ${report.totalInspected} inspected element(s)`);
  const note = hiddenByRuleNote(hiddenByRule);
  if (note) lines.push(`    ${DIM}${note}${RESET}`);
  const CONSOLE_ROWS = 6;
  for (const { row: o } of shown.slice(0, CONSOLE_ROWS)) {
    const detail =
      o.kind === "horizontal-overflow"
        ? `scrollW ${o.after.scrollWidth.toFixed(0)} > clientW ${o.after.clientWidth.toFixed(0)}`
        : o.kind === "vertical-wrap"
          ? `h ${o.before.height.toFixed(0)} → ${o.after.height.toFixed(0)}`
          : "extends beyond parent right edge";
    lines.push(`    ${DIM}[${o.kind}] ${o.path} — ${detail}${RESET}`);
  }
  // This gate kept its silent cut when the other three were fixed: the
  // 2026-08-02 truncation pass added `--json` here but not the notice, so a
  // seventh issue still vanished without a trace.
  if (shown.length > CONSOLE_ROWS) {
    lines.push(`    ${DIM}… ${shown.length - CONSOLE_ROWS} more (see the report, or --json for all)${RESET}`);
  }
  lines.push(`  ${DIM}report: ${report.reportPath}${RESET}`);
  return lines.join("\n");
}

function renderReport(r: Omit<I18nStressReport, "reportPath">): string {
  const lines: string[] = [];
  lines.push("# i18n stress report");
  lines.push("");
  lines.push(`HTML: \`${r.html}\``);
  lines.push(
    `Inflation factor: **${r.inflateFactor}×** — each word's length scaled by this ` +
      `(equivalent to typical German/Finnish/Russian translation expansion).`,
  );
  lines.push("");
  lines.push("- Before: `" + r.beforeScreenshot + "`");
  lines.push("- After:  `" + r.afterScreenshot + "`");
  lines.push("");
  lines.push(`Inspected **${r.totalInspected}** text-bearing elements.`);
  lines.push("");
  if (r.overflowing.length === 0) {
    lines.push("## No overflow detected");
    lines.push("");
    lines.push(
      "Layout is robust against word-length inflation up to " +
        r.inflateFactor +
        "×. " +
        "(Real-world German typically 1.3-1.5×, Finnish/Russian up to 1.6×.) " +
        "Re-run with `--inflate 2` to stress-test further.",
    );
  } else {
    lines.push(`## Overflow / wrap issues: ${r.overflowing.length}`);
    lines.push("");
    lines.push(
      "Each row is the innermost element where the layout broke after " +
        "text inflation. `horizontal-overflow` = text doesn't fit inside its " +
        "box (clipped or scrolled). `extends-beyond-parent` = element spills " +
        "past its parent's right edge. `vertical-wrap` = element grew taller, " +
        "usually because text wrapped to extra lines.",
    );
    lines.push("");
    lines.push("| Kind | Path | Text (truncated) | Before W×H | After W×H | Detail |");
    lines.push("|---|---|---|---|---|---|");
    for (const o of r.overflowing.slice(0, 20)) {
      const detail =
        o.kind === "horizontal-overflow"
          ? `scrollW=${o.after.scrollWidth.toFixed(0)} clientW=${o.after.clientWidth.toFixed(0)}`
          : o.kind === "vertical-wrap"
            ? `+${(o.after.height - o.before.height).toFixed(0)}px height`
            : "—";
      const bw = `${o.before.width.toFixed(0)}×${o.before.height.toFixed(0)}`;
      const aw = `${o.after.width.toFixed(0)}×${o.after.height.toFixed(0)}`;
      lines.push(`| ${o.kind} | \`${o.path}\` | \`${o.text}\` | ${bw} | ${aw} | ${detail} |`);
    }
    if (r.overflowing.length > 20)
      lines.push(`\n_… ${r.overflowing.length - 20} more row(s) omitted; the JSON report has all of them._`);
  }
  lines.push("");
  lines.push("## Suggested next step");
  lines.push("");
  if (r.overflowing.length === 0) {
    lines.push(
      "Layout is i18n-robust at " +
        r.inflateFactor +
        "×. Consider testing common " +
        "edge cases like a single very long word (German compound noun, URL slug).",
    );
  } else {
    lines.push("1. Open `after.png` and locate each element listed above.");
    lines.push(
      "2. For `horizontal-overflow` rows: the box has a fixed `width` or its " +
        "container does. Switch to `max-width` + `min-width: 0`, or allow wrapping with " +
        "`white-space: normal` / `word-break: break-word`.",
    );
    lines.push(
      "3. For `vertical-wrap` rows: this is usually fine (text wrapped as expected), " +
        "but verify the element's container can grow. If the container has a fixed `height` " +
        "the wrapped text will be clipped — change to `min-height`.",
    );
    lines.push(
      "4. For `extends-beyond-parent` rows: the element's content escapes its parent " +
        "via `position: absolute`, negative margins, or a `width: 100vw` that ignores " +
        "container constraints. Audit width-related declarations.",
    );
    lines.push("5. Re-run `vlmkit stress i18n`. The overflow list should empty out.");
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `stress i18n` is declared in `../gates/stress.gate.ts` and driven by the core runner
 * (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument parsing,
 * `--json`, `--advisory`, the run ledger and the exit code.
 */
