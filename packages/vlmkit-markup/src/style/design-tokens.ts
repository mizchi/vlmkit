#!/usr/bin/env node
/**
 * Design-token / scale-conformance check.
 *
 * Renders an HTML page, walks every visible element, samples
 * computed-style values for tokenized properties, and flags values
 * not on the configured design scale:
 *
 *   - `border-radius`  — should be on a discrete scale (e.g.,
 *                        0, 4, 8, 12, 16, 24)
 *   - `padding` / `margin` (spacing) — on a 4 px / 8 px grid
 *   - `box-shadow` — limited number of distinct shadow tiers
 *   - `z-index` — on a layered scale (e.g., 0, 1, 10, 100, 1000)
 *
 * Per-property: list each element using a value not on the scale,
 * the value itself, and the nearest in-scale value (= suggested
 * replacement).
 *
 * Defaults are common conservative scales; override per check with
 * flags or a JSON config file.
 *
 * Usage:
 *   vlmkit check tokens <html-or-url>
 *   vlmkit check tokens <url> --radius-scale 0,4,8,12,16,24
 *   vlmkit check tokens <url> --config tokens.json
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page } from "playwright";
import { handleCliError } from "@mizchi/vlmkit-core/cli-error.ts";
import { DIM, RESET, GREEN, RED, YELLOW, BOLD, CYAN } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { ruleTier, hiddenByRuleNote } from "@mizchi/vlmkit-core/plugin/rule-tier.ts";
import { sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";
import { type PageLoadOptions, navigatePage } from "@mizchi/vlmkit-core/page-load.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";

import {
  judgeDesignTokens,
  SAMPLE_SCRIPT,
  type DesignTokenAnalysis,
  type DesignTokenConfig,
  type DesignTokenSample,
  type ScaleViolation,
} from "./design-token-measurement.ts";

export type { DesignTokenConfig, ScaleViolation, ShadowFinding } from "./design-token-measurement.ts";

export interface DesignTokensOptions extends PageLoadOptions {
  source: string;
  outputDir: string;
  reportPath?: string;
  viewport?: { width: number; height: number };
  config?: DesignTokenConfig;
  /**
   * `--strict` — the gate emits its findings as `suspect` instead of `warn`.
   *
   * The measurement does not use it; it is echoed into the report so `formatDesignTokensReport`
   * can mark the rows at the severity they were actually emitted at. The rule table says
   * `warn`, and the rule view reads the table, so without this the prose printed a yellow `!`
   * over a run that exits 1.
   */
  strict?: boolean;
}

export interface DesignTokensReport extends DesignTokenAnalysis {
  reportPath: string;
}

function isUrl(s: string): boolean {
  return /^https?:\/\//.test(s);
}

export async function runDesignTokens(options: DesignTokensOptions): Promise<DesignTokensReport> {
  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true });
  const viewport = options.viewport ?? { width: 1280, height: 720 };
  // Returned out of the callback, not assigned into an outer `let` — TypeScript's
  // definite-assignment analysis does not follow an assignment made in a closure.
  const samples = await withBrowser(async (browser) => {
    const page = await browser.newPage({ viewport });
    // `sourceToUrl` is identity for a URL, so the two branches were the same
    // call; one navigation now, honouring --timeout / --wait-until / --har.
    await navigatePage(page, sourceToUrl(options.source), options);
    const collected = (await page.evaluate(SAMPLE_SCRIPT)) as DesignTokenSample[];
    await page.close();
    return collected;
  });

  const report = judgeDesignTokens(samples, { ...options, viewport });
  const reportPath = options.reportPath ?? join(outputDir, "report.md");
  await writeFile(reportPath, renderReport(report));
  return { ...report, reportPath };
}

/**
 * Terminal summary. Extracted from `runDesignTokens`, which used to
 * `console.log` from inside the measurement — that made the function unusable
 * from the MCP server or a test without capturing stdout, and it is why the
 * gate contract keeps `run` and `format` apart.
 */
export function formatDesignTokensReport(report: DesignTokensReport, rules?: RuleView): string {
  const lines: string[] = [];
  lines.push(`  ${BOLD}${CYAN}vlmkit check tokens${RESET}`);
  lines.push(`  ${DIM}source: ${report.source}  inspected: ${report.inspectedCount} element(s)${RESET}`);
  // Two rules, and this gate is the one most likely to have one of them turned off: a scale is
  // the project's own choice, so `--rule scale-violation=off` with `shadow-tier-excess` left on
  // is an ordinary configuration. It used to print all 29 scale violations either way.
  // `--strict` emits the findings as suspect, and the rule table says warn, so the declared
  // severity has to come from the run rather than from the table — otherwise the marker
  // disagrees with the exit code on exactly the runs someone turned strict on for.
  const declared = report.strict ? "suspect" : "warn";
  const scaleTier = ruleTier(rules, "scale-violation", declared);
  const shadowTier = ruleTier(rules, "shadow-tier-excess", declared);
  const byProperty = new Map<string, number>();
  if (scaleTier !== "off") {
    for (const v of report.violations) byProperty.set(v.property, (byProperty.get(v.property) ?? 0) + 1);
  }
  const shadowOver = report.shadow.distinctShadows.length > report.shadow.allowedTiers;
  const shownShadow = shadowOver && shadowTier !== "off";
  const totalFindings = (scaleTier === "off" ? 0 : report.violations.length) + (shownShadow ? 1 : 0);
  const worst = [scaleTier, shadowTier].includes("suspect") ? "suspect" : "warn";
  const icon =
    totalFindings === 0
      ? `${GREEN}\u2713${RESET}`
      : worst === "suspect"
        ? `${RED}\u2717${RESET}`
        : `${YELLOW}!${RESET}`;
  lines.push(`  ${icon} ${totalFindings} finding(s)`);
  const hidden = new Map<string, number>();
  if (scaleTier === "off" && report.violations.length > 0) hidden.set("scale-violation", report.violations.length);
  if (shadowTier === "off" && shadowOver) hidden.set("shadow-tier-excess", 1);
  const note = hiddenByRuleNote(hidden);
  if (note) lines.push(`    ${DIM}${note}${RESET}`);
  for (const [prop, n] of byProperty) {
    lines.push(`    ${DIM}${prop.padEnd(15)} ${n} violation(s)${RESET}`);
  }
  if (shownShadow) {
    lines.push(
      `    ${DIM}box-shadow      ${report.shadow.distinctShadows.length} distinct` +
        ` (allowed: ${report.shadow.allowedTiers})${RESET}`,
    );
  }
  lines.push(`  ${DIM}report: ${report.reportPath}${RESET}`);
  return lines.join("\n");
}

function renderReport(r: Omit<DesignTokensReport, "reportPath">): string {
  const lines: string[] = [];
  lines.push("# Design-token conformance report");
  lines.push("");
  lines.push(`Source: \`${r.source}\` at ${r.viewport.width}×${r.viewport.height}`);
  lines.push(`Inspected **${r.inspectedCount}** visible element(s).`);
  lines.push("");
  lines.push("## Scales");
  lines.push("");
  lines.push(`- radius:  \`${r.config.radius.join(", ")}\``);
  lines.push(`- spacing: \`${r.config.spacing.join(", ")}\``);
  lines.push(`- z-index: \`${r.config.zIndex.join(", ")}\``);
  lines.push(`- shadow tiers (max distinct): \`${r.config.shadowTiers}\``);
  lines.push(`- tolerance: \`±${r.config.tolerance}px\``);
  lines.push("");

  const byProperty = new Map<string, ScaleViolation[]>();
  for (const v of r.violations) {
    const list = byProperty.get(v.property) ?? [];
    list.push(v);
    byProperty.set(v.property, list);
  }

  if (r.violations.length === 0 && r.shadow.distinctShadows.length <= r.shadow.allowedTiers) {
    lines.push("## ✓ All values conform to the configured scales.");
    return lines.join("\n");
  }

  lines.push(
    `## Violations: ${r.violations.length} scale + ${r.shadow.distinctShadows.length > r.shadow.allowedTiers ? "1" : "0"} shadow-tier`,
  );
  lines.push("");

  for (const [prop, list] of byProperty) {
    lines.push(`### ${prop}: ${list.length} violation(s)`);
    lines.push("");
    lines.push("| Element | Side | Value | Nearest in-scale | Δ |");
    lines.push("|---|---|---|---|---|");
    for (const v of list.slice(0, 20)) {
      const side = v.side ?? "—";
      const delta = (v.value - v.nearest).toFixed(2);
      lines.push(`| \`${v.path}\` | ${side} | ${v.value.toFixed(2)} | ${v.nearest} | ${delta} |`);
    }
    if (list.length > 20) lines.push(`| _…${list.length - 20} more_ | | | | |`);
    lines.push("");
  }

  if (r.shadow.distinctShadows.length > r.shadow.allowedTiers) {
    lines.push(
      `### box-shadow: ${r.shadow.distinctShadows.length} distinct tier(s) (allowed: ${r.shadow.allowedTiers})`,
    );
    lines.push("");
    lines.push("Distinct normalized shadow values found:");
    lines.push("");
    for (const s of r.shadow.distinctShadows.slice(0, 12)) {
      lines.push(`- \`${s}\``);
    }
    lines.push("");
  }

  lines.push("## Suggested next step");
  lines.push("");
  lines.push('1. Replace each violating value with its nearest in-scale equivalent (the "Nearest in-scale" column).');
  lines.push(
    "2. If a value needs to be off-scale (intentional outlier), document why in a comment — the violation is a code smell, not a hard ban.",
  );
  lines.push(
    "3. Consolidate `box-shadow` values into a small named tier set (e.g., `--shadow-sm`, `--shadow-md`, `--shadow-lg`) and reference the variables instead of inline values.",
  );
  lines.push("4. Re-run `vlmkit check tokens`. The violation count should drop.");
  lines.push("");
  return lines.join("\n");
}

async function loadConfig(path: string | undefined): Promise<DesignTokenConfig | undefined> {
  if (!path) return undefined;
  const raw = await readFile(resolve(path), "utf-8");
  return JSON.parse(raw) as DesignTokenConfig;
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check tokens` is declared in `../gates/tokens.gate.ts` and driven by the core runner
 * (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument parsing,
 * `--json`, `--advisory`, the run ledger and the exit code.
 */
