#!/usr/bin/env node
/**
 * Layout contract — deterministic verification of a brief's STRUCTURAL
 * requirements (docs/design/creative-markup-eval.md follow-up, 2026-07-30).
 *
 * S14a verification measured "sidebar is 260px at 1280" and "stats strip
 * is 2x2 at 768" with ad-hoc DOM scripts; this gate makes those checks a
 * declarative artifact the brief can carry, the loop can run, and the
 * verifier does not have to re-invent. Same shape as the interaction
 * behavioral contract: the reference is a small machine-checkable spec,
 * the measurement is pure DOM math, no VLM.
 *
 * Contract JSON:
 *   {
 *     "rules": [
 *       { "selector": ".sidebar",     "at": 1280, "width": 260 },
 *       { "selector": ".stat-cell",   "at": 1280, "perRow": 4 },
 *       { "selector": ".stat-cell",   "at": 768,  "perRow": 2 },
 *       { "selector": ".stat-cell",   "at": 375,  "perRow": 1 },
 *       { "selector": ".sidebar",     "at": 768,  "fullWidth": true },
 *       { "selector": ".sidebar",     "at": 768,  "above": "main" },
 *       { "selector": ".faq details", "at": 1280, "count": 2 },
 *       { "selector": "#drawer",      "at": 375,  "visible": false }
 *     ]
 *   }
 *
 * Assertions per rule (any subset; all present ones must hold):
 *   width (±tolerance, default 1) / minWidth / maxWidth — first match's box
 *   perRow    — modal number of matches per visual row (tops clustered ±8px)
 *   fullWidth — first match spans ≥95% of the viewport width
 *   above     — every match's bottom sits above every `above`-match's top
 *   count     — number of visible matches
 *   visible   — whether at least one visible match exists
 *
 * CLI:
 *   vlmkit check layout <html-or-url> --contract contract.json [--json]
 */
import { readFile } from "node:fs/promises";
import { withAuthState } from "@mizchi/vlmkit-core/auth-state.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { type PageLoadOptions, navigatePage } from "@mizchi/vlmkit-core/page-load.ts";
import { appendRunLedger } from "@mizchi/vlmkit-core/run-ledger.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { FindingSeverity, RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { ruleTier } from "@mizchi/vlmkit-core/plugin/rule-tier.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";

import {
  collectLayoutRects,
  evaluateLayoutRule,
  layoutViewportHeight,
  type LayoutContract,
  type LayoutReport,
  type LayoutRuleResult,
} from "./layout-contract-rules.ts";

export * from "./layout-contract-rules.ts";

export interface LayoutVerifyOptions extends PageLoadOptions {
  /**
   * Playwright storage-state file so gates can measure pages behind a
   * login. Falls back to VLMKIT_STORAGE_STATE. See auth-state.ts.
   */
  storageState?: string;
  source: string;
  contract: LayoutContract;
  /** Height per viewport width (defaults match check integrity). */
  heights?: Record<number, number>;
}

export async function runLayoutVerify(options: LayoutVerifyOptions): Promise<LayoutReport> {
  const results: LayoutRuleResult[] = [];
  let redirected: string | undefined;
  /** Deduped across viewports: one typo should be reported once, not once per width. */
  const invalidSelectors = new Set<string>();
  await withBrowser(async (browser) => {
    const url = sourceToUrl(options.source);
    const widths = [...new Set(options.contract.rules.map((r) => r.at))].sort((a, b) => b - a);
    for (const width of widths) {
      const height = options.heights?.[width] ?? layoutViewportHeight(width);
      const page = await browser.newPage(withAuthState({ viewport: { width, height } }, options.storageState));
      await navigatePage(page, url, options);
      redirected ??= /^https?:\/\//.test(options.source)
        ? (describeRedirect(options.source, page.url()) ?? undefined)
        : undefined;
      const rules = options.contract.rules.filter((r) => r.at === width);
      const selectors = [...new Set(rules.flatMap((r) => (r.above ? [r.selector, r.above] : [r.selector])))];
      const collected = await page.evaluate(collectLayoutRects, selectors);
      const rectMap = collected.rects;
      for (const sel of collected.invalid) invalidSelectors.add(sel);
      for (const rule of rules) {
        results.push(
          evaluateLayoutRule(rule, {
            viewport: width,
            rects: rectMap[rule.selector] ?? [],
            ...(rule.above ? { aboveRects: rectMap[rule.above] ?? [] } : {}),
          }),
        );
      }
      await page.close();
    }
  });
  const passed = results.filter((r) => r.passed).length;
  // A redirect cannot be `done`: the rules were evaluated against a page the
  // caller did not ask for, so even "all passed" would be a claim about the
  // login screen.
  // An invalid selector cannot be `done` either, for the same reason as a redirect: a
  // rule naming it was not evaluated against anything, and `visible: false` would have
  // passed on the strength of that.
  const invalid = [...invalidSelectors];
  const done = passed === results.length && !redirected && invalid.length === 0;
  appendRunLedger({
    tool: "layout-contract",
    source: options.source,
    headline: {
      done,
      passed,
      total: results.length,
      ...(redirected ? { redirected: true } : {}),
      ...(invalid.length > 0 ? { invalidSelectors: invalid.length } : {}),
    },
  });
  return {
    source: options.source,
    results,
    passed,
    total: results.length,
    done,
    ...(redirected ? { redirected } : {}),
    ...(invalid.length > 0 ? { invalidSelectors: invalid } : {}),
  };
}

/**
 * `evaluateLayoutRule` names its checks in camelCase; rule ids are slugs.
 *
 * Lives here rather than in `../gates/layout.gate.ts` because both the gate's `findings` and
 * this module's formatter need the same mapping, and a second copy is how a formatter starts
 * printing a failure under a rule id the runner suppressed by another name.
 */
export const LAYOUT_CHECK_RULE_IDS: Record<string, string> = {
  visible: "visible",
  count: "count",
  width: "width",
  minWidth: "min-width",
  maxWidth: "max-width",
  minHeight: "min-height",
  fullWidth: "full-width",
  perRow: "per-row",
  above: "above",
  "(no assertion)": "no-assertion",
};

/** The rule a failing check is reported under — the shared half of `findings`. */
export function layoutCheckRule(checkName: string): string {
  return LAYOUT_CHECK_RULE_IDS[checkName] ?? "no-assertion";
}

export function formatLayoutReport(report: LayoutReport, rules?: RuleView): string {
  const lines: string[] = [];
  const tierOf = (ruleId: string, emitted: FindingSeverity = "suspect") => ruleTier(rules, ruleId, emitted);
  const markFor = (tier: "off" | FindingSeverity) =>
    tier === "suspect" ? `${RED}✗${RESET}` : tier === "warn" ? `${YELLOW}!${RESET}` : `${DIM}i${RESET}`;
  // A contract gate states a verdict, so being rule-blind hurt here in a way it does not
  // elsewhere: `VIOLATED` printed over the runner's `exits 0`, for a rule the project turned
  // off deliberately. The verdict is recomputed from what still reports; `passed/total` are
  // measurements and stay exactly as measured.
  const offChecks = new Map<string, number>();
  const failures = report.results.flatMap((r) =>
    r.checks.filter((c) => !c.passed).map((c) => ({ result: r, check: c, rule: layoutCheckRule(c.name) })),
  );
  for (const f of failures) {
    if (tierOf(f.rule) === "off") offChecks.set(f.rule, (offChecks.get(f.rule) ?? 0) + 1);
  }
  const liveFailures = failures.filter((f) => tierOf(f.rule) !== "off");
  const violated =
    liveFailures.length > 0 ||
    (report.redirected !== undefined && tierOf("redirected") !== "off") ||
    ((report.invalidSelectors ?? []).length > 0 && tierOf("invalid-selector") !== "off");
  lines.push(`${BOLD}${CYAN}vlmkit check layout${RESET}`);
  lines.push(`${DIM}source: ${report.source}${RESET}`);
  lines.push("");
  lines.push(
    `verdict: ${violated ? `${RED}VIOLATED${RESET}` : `${GREEN}SATISFIED${RESET}`} (${report.passed}/${report.total} rules)`,
  );
  if (report.redirected && tierOf("redirected") !== "off") {
    // Ahead of the per-rule list: without this a stale session reads as
    // "your cards are missing", sending the reader to debug their markup.
    lines.push(`${markFor(tierOf("redirected"))} ${report.redirected}${RESET}`);
    lines.push(`${DIM}  Every rule below was evaluated against that page.${RESET}`);
  }
  if (tierOf("invalid-selector") !== "off") {
    for (const selector of report.invalidSelectors ?? []) {
      // Also ahead of the list, and for the same reason: below, this reads as
      // "no match", which sends the reader to their markup instead of their contract.
      lines.push(
        `${markFor(tierOf("invalid-selector"))} \`${selector}\` is not valid CSS — the browser refused it${RESET}`,
      );
      lines.push(
        `${DIM}  Rules naming it measured nothing; a \`visible: false\` rule would have passed on that.${RESET}`,
      );
    }
  }
  lines.push("");
  for (const r of report.results) {
    const ruleFailures = r.checks.filter((c) => !c.passed).map((c) => layoutCheckRule(c.name));
    const liveHere = ruleFailures.some((id) => tierOf(id) !== "off");
    const mark = r.passed || !liveHere ? `${GREEN}✓${RESET}` : `${RED}✗${RESET}`;
    lines.push(`${mark} ${r.rule.selector} @${r.viewport}`);
    for (const c of r.checks) {
      if (c.passed) {
        lines.push(`    ${GREEN}✓${RESET} ${c.name}: expected ${c.expected}`);
        continue;
      }
      const ruleId = layoutCheckRule(c.name);
      const tier = tierOf(ruleId);
      // A failing check under an `off` rule keeps its row — the contract still names it, and a
      // vanished line reads as a contract that no longer covers the selector — but it states
      // what it measured without claiming a violation.
      if (tier === "off") {
        lines.push(
          `    ${DIM}- ${c.name}: expected ${c.expected}, measured ${c.measured} — NOT reported (${ruleId} off)${RESET}`,
        );
        continue;
      }
      const retuned = tier === "suspect" ? "" : ` ${DIM}[${ruleId} re-tuned to ${tier}]${RESET}`;
      lines.push(
        `    ${markFor(tier)} ${c.name}: expected ${c.expected}, ${RED}measured ${c.measured}${RESET}${retuned}`,
      );
    }
  }
  if (offChecks.size > 0) {
    const detail = [...offChecks].map(([rule, n]) => `${rule} x${n}`).join(", ");
    lines.push("");
    lines.push(
      `${DIM}${[...offChecks.values()].reduce((a, b) => a + b, 0)} failing check(s) not reported — rule turned off (${detail})${RESET}`,
    );
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check layout` is declared in `../gates/layout.gate.ts` and driven by the core
 * runner (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument
 * parsing, `--json`, `--advisory`, the run ledger and the exit code.
 */
