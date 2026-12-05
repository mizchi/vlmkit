/**
 * `check color` — the browser half: collect every visible box's colours, then judge them.
 *
 * The roles, both WCAG rules and the pure judge live in
 * `@mizchi/vlmkit-judge/color-roles.ts`, which runs on a snapshot and never on a
 * page. They are re-exported here so every existing import keeps working.
 */

import { resolve, dirname } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { settlePage, sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";
import { withAuthState } from "@mizchi/vlmkit-core/auth-state.ts";
import { appendRunLedger } from "@mizchi/vlmkit-core/run-ledger.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { applyColorScheme, type PageLoadOptions } from "@mizchi/vlmkit-core/page-load.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { applyRuleTiers, hiddenByRuleNote } from "@mizchi/vlmkit-core/plugin/rule-tier.ts";
import { COLLECT_COLOR_ROLES } from "./style-measurement.ts";
import {
  colorOnlyLinks,
  invisibleControls,
  judgeColorRoles,
  trimPalette,
  type ColorRolesInput,
  type ColorRolesReport,
  type ColorUse,
} from "@mizchi/vlmkit-judge/color-roles.ts";
import { parseSceneElements, sceneToColorRolesInput } from "@mizchi/vlmkit-judge/scene.ts";

export { COLLECT_COLOR_ROLES } from "./style-measurement.ts";
export * from "@mizchi/vlmkit-judge/color-roles.ts";

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const pct = (n: number, total: number): string => (total <= 0 ? "  —  " : `${((n / total) * 100).toFixed(1)}%`);

function paletteBlock(name: string, list: readonly ColorUse[], limit = 5): string[] {
  const kept = trimPalette(list);
  if (kept.length === 0) return [`  ${name.padEnd(9)} ${DIM}—${RESET}`];
  const total = kept.reduce((n, c) => n + c.area, 0);
  const lines = [`  ${name.padEnd(9)} ${kept.length} distinct`];
  for (const c of kept.slice(0, limit)) {
    lines.push(
      `    ${c.hex}  ${pct(c.area, total).padStart(6)}  ${String(c.count).padStart(4)} el` +
        `  ${DIM}${c.samples[0] ?? ""}${RESET}`,
    );
  }
  if (kept.length > limit) lines.push(`    ${DIM}…and ${kept.length - limit} more${RESET}`);
  return lines;
}

export function formatColorRolesReport(report: ColorRolesReport, rules?: RuleView): string {
  const out: string[] = [];
  const verdictColor = report.verdict === "consistent" ? GREEN : report.verdict === "not-judged" ? YELLOW : RED;
  out.push("");
  out.push(`${BOLD}${CYAN}vlmkit check color${RESET}`);
  out.push(`${DIM}source: ${report.source}${RESET}`);
  if (report.colorScheme) out.push(`${DIM}color scheme: ${report.colorScheme} (prefers-color-scheme emulated)${RESET}`);
  out.push("");
  // The prose has to know when a rule was turned off or re-tuned, or it prints a
  // verdict drawn from findings the reader can no longer see.
  const tiers = applyRuleTiers(report.findings, (f) => ({ rule: f.kind, emitted: f.severity }), rules);
  const shown = tiers.shown;
  const suspects = shown.filter((f) => f.tier === "suspect").length;
  out.push(
    `verdict: ${verdictColor}${report.verdict.toUpperCase()}${RESET}` +
      ` (${shown.length} finding(s)${suspects > 0 ? `, ${suspects} suspect` : ""})`,
  );
  const hidden = hiddenByRuleNote(tiers.hiddenByRule);
  if (hidden) out.push(`${DIM}  ${hidden} — the verdict word above predates the settings${RESET}`);
  out.push(
    `${DIM}  measured: ${report.controls.length} control(s), ${report.links.length} link(s) in a text flow` +
      ` — from ${report.boxes} visible box(es)${RESET}`,
  );
  if (report.controlsSkipped.length > 0) {
    out.push(
      `${DIM}  ${report.controlsSkipped.length} control(s) not measurable: background-image behind them${RESET}`,
    );
  }
  out.push("");
  out.push(
    `${BOLD}Palette${RESET} ${DIM}(by painted area; reported, never judged — see the rejected candidates in the module docs)${RESET}`,
  );
  out.push(...paletteBlock("surfaces", report.palette.surfaces));
  out.push(...paletteBlock("ink", report.palette.ink));
  out.push(...paletteBlock("marks", report.palette.marks));
  out.push(
    `  ${DIM}base ${report.base?.hex ?? "?"}` +
      (report.base?.count === 0 ? " (page background; nothing declares one)" : "") +
      `, body ink ${report.bodyInk?.hex ?? "?"}` +
      `, link ink ${report.linkInk?.hex ?? "none"}` +
      (report.linkInk ? ` on ${report.linkInk.count} element(s)` : " — every link is set in the body ink") +
      `${RESET}`,
  );

  // Tiers, not the emitted severity: a rule promoted to suspect or demoted to
  // info by project settings has to print where the reader expects it.
  const carried = shown.filter((f) => f.tier !== "info");
  const info = shown.filter((f) => f.tier === "info");
  if (carried.length > 0) {
    out.push("");
    out.push(`${BOLD}Findings${RESET}`);
    for (const f of carried) {
      out.push(
        `  ${f.tier === "suspect" ? RED + "✗" : YELLOW + "!"}${RESET} [${f.row.kind}]:` +
          ` ${f.row.selector ? `${f.row.selector} — ` : ""}${f.row.message}`,
      );
    }
  }
  if (info.length > 0) {
    out.push("");
    out.push(`${BOLD}Informational${RESET} ${DIM}(true, but does not carry the verdict)${RESET}`);
    for (const f of info) out.push(`  ${DIM}i${RESET} [${f.row.kind}]: ${f.row.message}`);
  }
  if (report.allowed.length > 0) {
    out.push("");
    out.push(`${BOLD}Signed off${RESET} ${DIM}(--allow; off the verdict, still listed)${RESET}`);
    for (const a of report.allowed) out.push(`  ${DIM}-${RESET} ${a.selector} — ${a.reason}`);
  }
  if (report.unusedAllow.length > 0) {
    out.push("");
    out.push(
      `${YELLOW}${report.unusedAllow.length} --allow rule(s) matched nothing: ${report.unusedAllow.join(", ")}${RESET}`,
    );
  }
  out.push("");
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export interface ColorRolesOptions extends PageLoadOptions {
  source: string;
  viewport?: number;
  allow?: readonly string[];
  storageState?: string;
  reportPath?: string;
}

export async function runColorRolesCheck(options: ColorRolesOptions): Promise<ColorRolesReport> {
  return await withBrowser(async (browser) => {
    const width = options.viewport ?? 1280;
    const page = await browser.newPage(withAuthState({ viewport: { width, height: 900 } }, options.storageState));
    await applyColorScheme(page, options.colorScheme);
    if (options.har) await page.routeFromHAR(resolve(options.har), { notFound: "abort" });
    // Redirects only mean something for http(s); the URL itself comes from the shared converter.
    const isUrl = /^https?:\/\//.test(options.source);
    const url = sourceToUrl(options.source);
    await page.goto(url, {
      waitUntil: options.waitUntil ?? "networkidle",
      timeout: options.timeout ?? 30000,
    });
    await settlePage(page, 250);
    const redirect = isUrl ? describeRedirect(options.source, page.url()) : null;
    const input = (await page.evaluate(COLLECT_COLOR_ROLES)) as ColorRolesInput;
    return await judgeCollectedColorRoles(input, redirect, options);
  });
}

/**
 * The judging half of `runColorRolesCheck`, for a palette collected earlier — by this runner,
 * or by `scan style` into a snapshot. Same judge, redirect finding, ledger entry and
 * `--report` file.
 */
export async function judgeCollectedColorRoles(
  input: ColorRolesInput,
  redirect: string | null,
  options: Pick<ColorRolesOptions, "source" | "allow" | "reportPath" | "colorScheme">,
): Promise<ColorRolesReport> {
  const report = judgeColorRoles(input, { source: options.source, allow: options.allow });
  if (options.colorScheme) report.colorScheme = options.colorScheme;
  if (redirect) {
    report.findings.unshift({ kind: "redirected", severity: "suspect", message: redirect });
  }
  return await finishColorRoles(report, options);
}

/**
 * `check color --elements scene.json`: the same judge over a scene instead of a page — a
 * canvas / WebGPU frame, a native toolkit, a game's HUD. No browser is started. The scene
 * contract (`@mizchi/vlmkit-judge/scene.ts`) says which fields each rule reads: `role`,
 * `color`, `background`, `border` + `border_color`, `underline`, `shadow` / `outline`.
 */
export async function runSceneColorRolesCheck(
  options: Pick<ColorRolesOptions, "allow" | "reportPath" | "viewport"> & { elementsPath: string },
): Promise<ColorRolesReport> {
  const elements = parseSceneElements(await readFile(options.elementsPath, "utf8"));
  const width = options.viewport ?? Math.max(0, ...elements.map((e) => e.left + e.width));
  const height = Math.max(0, ...elements.map((e) => e.top + e.height));
  const input = sceneToColorRolesInput(elements, { width, height });
  const report = judgeColorRoles(input, { source: options.elementsPath, allow: options.allow });
  return await finishColorRoles(report, { source: options.elementsPath, reportPath: options.reportPath });
}

/** The run ledger and the optional markdown report, whichever source the snapshot came from. */
async function finishColorRoles(
  report: ColorRolesReport,
  options: { source: string; reportPath?: string },
): Promise<ColorRolesReport> {
  {
    appendRunLedger({
      tool: "check-color",
      source: options.source,
      headline: {
        verdict: report.verdict,
        base: report.base?.hex ?? null,
        bodyInk: report.bodyInk?.hex ?? null,
        linkInk: report.linkInk?.hex ?? null,
        invisibleControls: invisibleControls(report.controls).length,
        colorOnlyLinks: colorOnlyLinks(report.links).weak.length,
        unreadableColors: report.unreadable.reduce((n, u) => n + u.count, 0),
      },
    });
    if (options.reportPath) {
      const target = resolve(options.reportPath);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, markdownReport(report), "utf8");
    }
    return report;
  }
}

function markdownReport(report: ColorRolesReport): string {
  const rows = (name: string, list: readonly ColorUse[]) => {
    const kept = trimPalette(list);
    if (kept.length === 0) return [`### ${name}\n\nNone.\n`];
    const total = kept.reduce((n, c) => n + c.area, 0);
    return [
      `### ${name}\n`,
      "| colour | share of role | elements | example |",
      "|---|---|---|---|",
      ...kept.map((c) => `| \`${c.hex}\` | ${pct(c.area, total)} | ${c.count} | \`${c.samples[0] ?? ""}\` |`),
      "",
    ];
  };
  return [
    `# check color — ${report.source}`,
    "",
    `Verdict: **${report.verdict.toUpperCase()}** (${report.findings.length} finding(s))`,
    "",
    `Base \`${report.base?.hex ?? "?"}\`, body ink \`${report.bodyInk?.hex ?? "?"}\`,` +
      ` link ink \`${report.linkInk?.hex ?? "none"}\`.`,
    `${report.controls.length} control(s) and ${report.links.length} link(s) in a text flow measured,` +
      ` from ${report.boxes} visible boxes.`,
    "",
    "## Palette",
    "",
    ...rows("Surfaces", report.palette.surfaces),
    ...rows("Ink", report.palette.ink),
    ...rows("Marks", report.palette.marks),
    "## Findings",
    "",
    ...(report.findings.length === 0
      ? ["None."]
      : report.findings.map(
          (f) => `- **${f.kind}** (${f.severity})${f.selector ? ` \`${f.selector}\`` : ""}: ${f.message}`,
        )),
    "",
  ].join("\n");
}
