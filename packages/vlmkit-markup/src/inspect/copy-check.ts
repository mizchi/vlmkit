#!/usr/bin/env node
/**
 * Copy fidelity gate.
 *
 * "Placeholder text is a bug" is a ground rule of the markup skills, but it
 * had no detector — text truth lived only in the target pixels and the
 * verifier's eyes. This closes it with two checks:
 *
 *   1. Placeholder scan (always on): lorem-ipsum and template-filler
 *      phrases in the rendered page text are suspects.
 *   2. Manifest check (opt-in, `--manifest copy.md`): every non-empty
 *      line of the manifest must appear in the VISIBLY rendered text
 *      (markdown headings in the manifest are section comments, not
 *      required lines). The manifest is the copy twin of the motion
 *      brief — a small text carrier for truth a screenshot can't
 *      transport reliably (exact spellings, punctuation, casing).
 *      Matching runs against visible text, not raw innerText: a line
 *      present only in invisible text (font-size:0 / opacity:0 /
 *      transparent color) is reported as `copy-invisible` — observed
 *      as an agent gaming vector in the S18 run.
 *   3. Target-image check (opt-in, `--target target.png`): each rendered
 *      text block's bbox is cropped out of the target image and stacked
 *      into contact sheets. Without an API key the sheets + a worksheet
 *      go to `--out` for the agent's own vision to review; with `--vlm`
 *      a VLM transcribes each crop and mismatches become suspects.
 *      This is the gate for copy truth that exists ONLY in pixels (no
 *      manifest, no reference page) — the S9 class of bug.
 *
 * Disclosure-state sweep (default on, `--no-states` to skip): before
 * matching, closed `<details>` are opened and unselected `[role=tab]` /
 * `[aria-expanded=false]` controls are clicked, capturing the text each
 * state reveals. Manifest lines found only in a revealed state PASS
 * (with provenance) instead of reading as missing. Without this the
 * gate only saw default-state text, which incentivized agents to ship
 * disclosures open-by-default just to satisfy the manifest (observed in
 * the S14a creative run). Placeholder text hiding in a closed panel is
 * still a suspect. The target-image check always uses the default state
 * (the screenshot is of the default state).
 *
 * Whitespace is normalized on both sides; comparison is case-sensitive
 * (casing is spec in copy). Checks 1-2 are deterministic; check 3 uses
 * vision only for READING — every coordinate is DOM/pixel math.
 *
 * CLI:
 *   vlmkit check copy <html-or-url> [--manifest <file>] [--target <png>] [--vlm [model]] [--no-states] [--json]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { PNG } from "pngjs";
import {
  buildContactSheets,
  COLLECT_TEXT_BLOCKS,
  compareTranscript,
  cropRegion,
  formatCopyWorksheet,
  TRANSCRIBE_PROMPT,
  type TextBlock,
} from "./copy-target.ts";
import { withAuthState } from "@mizchi/vlmkit-core/auth-state.ts";
import { appendRunLedger } from "@mizchi/vlmkit-core/run-ledger.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { type PageLoadOptions, navigatePage, navigationOptions } from "@mizchi/vlmkit-core/page-load.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { retuneNote, tierIssues } from "@mizchi/vlmkit-core/plugin/rule-prose.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { isUrlSource, sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";
import {
  type CopyCheckReport,
  type CopyIssue,
  type InvisibleReason,
  type StateSweep,
  type StateText,
  analyzeCopy,
  normalizeWhitespace,
  parseCopyManifest,
} from "@mizchi/vlmkit-judge/copy.ts";

import { COLLECT_RAW_TEXT, COLLECT_TEXT_VISIBILITY } from "./copy-measurement.ts";

export { COLLECT_RAW_TEXT, COLLECT_TEXT_VISIBILITY } from "./copy-measurement.ts";

// The judgement moved to the judge package; every name keeps its old import path.
export * from "@mizchi/vlmkit-judge/copy.ts";

/** Reveal actions beyond this are dropped from the sweep (and counted, loudly). */
const MAX_STATE_ACTIONS = 30;

/**
 * In-page action inventory for the disclosure-state sweep: tags each
 * reveal candidate (closed `<details>`, unselected `[role=tab]`,
 * `[aria-expanded=false]` control) with a `data-vlmkit-state` index and
 * returns their descriptors. The RUNNER performs the actions one at a
 * time and awaits a render commit between action and text capture —
 * reveal handlers that go through a microtask, requestAnimationFrame,
 * or a framework-batched render would otherwise update the DOM only
 * after a single synchronous evaluate had captured every state.
 */
export const TAG_STATE_ACTIONS = `(() => {
  const short = (el) => {
    const t = ((el && (el.innerText || el.textContent)) || "").replace(/\\s+/g, " ").trim();
    return t.length > 60 ? t.slice(0, 57) + "…" : t;
  };
  const actions = [];
  const push = (kind, el, label) => {
    if (el.hasAttribute("data-vlmkit-state")) return;
    el.setAttribute("data-vlmkit-state", String(actions.length));
    actions.push({ kind, label });
  };
  for (const d of document.querySelectorAll("details:not([open])")) {
    push("details", d, 'details "' + short(d.querySelector("summary")) + '"');
  }
  for (const t of document.querySelectorAll('[role="tab"]')) {
    if (t.getAttribute("aria-selected") !== "true") push("tab", t, 'tab "' + short(t) + '"');
  }
  for (const c of document.querySelectorAll('[aria-expanded="false"]')) {
    push("expand", c, c.tagName.toLowerCase() + '[aria-expanded] "' + short(c) + '"');
  }
  return actions;
})()`;

/** Double rAF + macrotask: lets microtask/rAF/framework-batched reveal handlers commit before the text capture. */
const AWAIT_RENDER_COMMIT = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0))))`;

/** Finish every finite animation (an entrance lands at its last keyframe); returns how many. */
export const LAND_FINITE_ANIMATIONS = `(() => {
  let n = 0;
  for (const a of document.getAnimations()) {
    const end = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming().endTime : Infinity;
    if (!Number.isFinite(Number(end))) continue;
    try { a.finish(); n++; } catch {}
  }
  return n;
})()`;

/** The visible half of COLLECT_TEXT_VISIBILITY (the disclosure sweep only needs this). */
export const COLLECT_VISIBLE_TEXT = `${COLLECT_TEXT_VISIBILITY}.visible`;

async function sweepDisclosureStates(page: { evaluate: (script: string) => Promise<unknown> }): Promise<StateSweep> {
  const actions = (await page.evaluate(TAG_STATE_ACTIONS)) as { kind: StateText["kind"]; label: string }[];
  const kept = actions.slice(0, MAX_STATE_ACTIONS);
  const states: StateText[] = [];
  for (let i = 0; i < kept.length; i++) {
    const performed = (await page.evaluate(`(() => {
      const el = document.querySelector('[data-vlmkit-state="${i}"]');
      if (!el) return false;
      try {
        if (el.tagName === "DETAILS") el.open = true;
        else el.click();
      } catch { return false; }
      return true;
    })()`)) as boolean;
    if (!performed) continue;
    await page.evaluate(AWAIT_RENDER_COMMIT);
    const text = (await page.evaluate(COLLECT_VISIBLE_TEXT)) as string;
    states.push({ kind: kept[i]!.kind, label: kept[i]!.label, text });
  }
  return { states, droppedActions: Math.max(0, actions.length - kept.length) };
}

export interface CopyCheckOptions extends PageLoadOptions {
  /**
   * Playwright storage-state file so gates can measure pages behind a
   * login. Falls back to VLMKIT_STORAGE_STATE. See auth-state.ts.
   */
  storageState?: string;
  source: string;
  html?: string;
  manifestPath?: string;
  /** Copy that must be GONE, one line per entry (CLI `--forbid`). */
  forbidPath?: string;
  viewport?: { width: number; height: number };
  /** Target screenshot for the image-side check. */
  targetPath?: string;
  /** Where sheets + worksheet go. Default: `.vlmkit/copy-review/`. */
  outDir?: string;
  /**
   * Transcribe one crop (PNG buffer) to text. Wired to a VLM by the
   * CLI's `--vlm`; injectable for tests. Absent = keyless agent mode.
   */
  readTargetText?: (cropPng: Buffer) => Promise<string>;
  /** Disclosure-state sweep before matching. Default true (`--no-states`). */
  exploreStates?: boolean;
  /**
   * Invisible-match reasons to accept as satisfied (CLI `--allow-invisible`).
   * Per-class, deliberate suppression — e.g. ["visually-hidden"] when the
   * team decides sr-only text may satisfy manifest lines. Default: none.
   */
  allowInvisible?: InvisibleReason[];
}

/** Rows beyond this are dropped from the sheets (and counted, loudly). */
const MAX_REVIEW_ROWS = 80;

export async function runCopyCheck(options: CopyCheckOptions): Promise<CopyCheckReport> {
  const target = options.targetPath ? PNG.sync.read((await readFile(options.targetPath)) as Buffer) : undefined;
  const viewport =
    options.viewport ??
    (target ? { width: target.width, height: Math.min(target.height, 4000) } : { width: 1280, height: 720 });

  let blocks: TextBlock[] = [];
  let stateSweep: StateSweep | undefined;
  let redirectNote: string | null = null;
  // The three texts come back out of the callback rather than being assigned into
  // outer `let`s: TypeScript's definite-assignment analysis does not follow an
  // assignment made inside a closure. The three above keep their outer `let`
  // because they have initializers, so no such error arises for them.
  const { pageText, visibleText, invisibleChunks } = await withBrowser(async (browser) => {
    const page = await browser.newPage(withAuthState({ viewport }, options.storageState));
    if (options.html !== undefined) {
      await page.setContent(options.html, navigationOptions(options));
    } else {
      const url = sourceToUrl(options.source);
      await navigatePage(page, url, options);
    }
    type Visibility = { visible: string; invisible: { reason: string; text: string }[] };
    const pageText = (await page.evaluate(COLLECT_RAW_TEXT)) as string;
    const onLoad = (await page.evaluate(COLLECT_TEXT_VISIBILITY)) as Visibility;
    // Copy an entrance animation is still fading in reads hidden on load ("Start free" at
    // opacity 0 until 700ms), and copy an exit removes reads hidden at rest (a toast). Read both:
    // a line is shown if either shows it, and hidden only if hidden in both.
    const landed = (await page.evaluate(LAND_FINITE_ANIMATIONS)) as number;
    let visibleText = onLoad.visible;
    let invisibleChunks = onLoad.invisible;
    if (landed > 0) {
      await page.evaluate(AWAIT_RENDER_COMMIT);
      const atRest = (await page.evaluate(COLLECT_TEXT_VISIBILITY)) as Visibility;
      visibleText = `${onLoad.visible}\n${atRest.visible}`;
      const seen = (text: string) => onLoad.visible.includes(text.trim()) || atRest.visible.includes(text.trim());
      invisibleChunks = [...onLoad.invisible, ...atRest.invisible].filter(
        (c, i, all) => !seen(c.text) && all.findIndex((d) => d.text === c.text) === i,
      );
    }
    if (target) {
      blocks = ((await page.evaluate(COLLECT_TEXT_BLOCKS)) as TextBlock[]).filter(
        (b) => b.y < target.height && b.x < target.width,
      );
    }
    if (options.exploreStates !== false) {
      stateSweep = await sweepDisclosureStates(page);
    }
    // "Copy missing" on a page you never reached is a misleading verdict:
    // an auth-walled route 302s to /login and every manifest line reads as
    // absent. Surface the redirect so the real cause is legible.
    if (isUrlSource(options.source)) redirectNote = describeRedirect(options.source, page.url());
    await page.close();
    return { pageText, visibleText, invisibleChunks };
  });

  const manifestLines = options.manifestPath
    ? parseCopyManifest(await readFile(options.manifestPath, "utf8"))
    : undefined;
  const forbiddenLines = options.forbidPath ? parseCopyManifest(await readFile(options.forbidPath, "utf8")) : undefined;
  const report = analyzeCopy({
    source: options.source,
    pageText,
    visibleText,
    invisibleChunks,
    ...(options.allowInvisible ? { allowInvisible: options.allowInvisible } : {}),
    ...(manifestLines ? { manifestLines } : {}),
    ...(forbiddenLines ? { forbiddenLines } : {}),
    ...(stateSweep ? { stateSweep } : {}),
  });
  if (redirectNote) {
    report.issues.unshift({ kind: "redirected", severity: "suspect", message: redirectNote });
  }

  if (target && options.targetPath) {
    const droppedBlocks = Math.max(0, blocks.length - MAX_REVIEW_ROWS);
    const kept = blocks.slice(0, MAX_REVIEW_ROWS);
    const outDir = options.outDir ?? join(dirname(resolve(options.source)), ".vlmkit-copy-review");
    await mkdir(outDir, { recursive: true });

    const mismatches: { text: string; read: string; y: number }[] = [];
    let reviewedBy: "vlm" | "agent" = "agent";
    if (options.readTargetText) {
      reviewedBy = "vlm";
      for (const block of kept) {
        const crop = cropRegion(target, block);
        const read = await options.readTargetText(PNG.sync.write(crop));
        const cmp = compareTranscript(block.text, read);
        if (!cmp.match) mismatches.push({ text: cmp.expected, read: cmp.read, y: block.y });
      }
      for (const m of mismatches) {
        report.issues.push({
          kind: "copy-image-mismatch",
          severity: "suspect",
          message: `Target image reads "${m.read}" where the attempt renders "${m.text}" (y=${m.y}). Fix the attempt's copy to match the target pixels.`,
        });
      }
    }

    const sheets = buildContactSheets(target, kept);
    const sheetFiles: string[] = [];
    for (let i = 0; i < sheets.length; i++) {
      const file = join(outDir, `copy-sheet-${i + 1}.png`);
      await writeFile(file, PNG.sync.write(sheets[i]!.png));
      sheetFiles.push(file);
    }
    const worksheetPath = join(outDir, "copy-review.md");
    await writeFile(
      worksheetPath,
      formatCopyWorksheet({
        source: options.source,
        target: options.targetPath,
        sheetFiles,
        sheets,
        blocks: kept,
      }),
    );
    report.imageReview = {
      blocks: kept.length,
      sheetFiles,
      worksheetPath,
      reviewedBy,
      mismatches,
      droppedBlocks,
    };
  }

  appendRunLedger({
    tool: "check-copy",
    source: options.source,
    ...(options.targetPath
      ? { target: options.targetPath }
      : options.manifestPath
        ? { target: options.manifestPath }
        : {}),
    headline: {
      missing: report.missingLines.length,
      placeholders: report.placeholders.length,
      manifestLines: report.manifestLines,
      ...(report.invisibleLines.length > 0 ? { invisibleOnly: report.invisibleLines.length } : {}),
      ...(report.allowedInvisibleLines.length > 0 ? { allowedInvisible: report.allowedInvisibleLines.length } : {}),
      ...(report.statesExplored > 0
        ? { statesExplored: report.statesExplored, revealedOnly: report.revealedLines.length }
        : {}),
      ...(report.imageReview
        ? {
            imageBlocks: report.imageReview.blocks,
            imageMismatches:
              report.imageReview.reviewedBy === "vlm" ? report.imageReview.mismatches.length : "pending-agent-review",
          }
        : {}),
    },
  });
  return report;
}

export function formatCopyCheckReport(report: CopyCheckReport, rules?: RuleView): string {
  const lines: string[] = [];
  const { shown, status, note } = tierIssues(report.issues, rules);
  // Element-rect mode (`copy-image.ts`) attaches its coverage fields to the same report
  // shape. Read structurally rather than through an import so this module keeps its one
  // direction of dependency — copy-image imports copy-check, never the reverse.
  const coverage = report as Partial<{
    skippedRules: { rule: string; reason: string }[];
    inertRules: { rule: string; reason: string }[];
    coverageNotes: string[];
    elements: number;
    textElements: number;
  }>;
  const imageMode = coverage.skippedRules !== undefined;
  lines.push(`${BOLD}${CYAN}vlmkit check copy${RESET}`);
  lines.push(`${DIM}source: ${report.source}${RESET}`);
  lines.push("");
  lines.push(`status: ${status}`);
  if (imageMode) {
    lines.push(
      `elements: ${coverage.elements ?? 0} (${coverage.textElements ?? 0} carrying text),` +
        ` ${report.textLength} chars`,
    );
  } else {
    lines.push(`rendered text: ${report.textLength} chars`);
  }
  if (report.statesExplored > 0) {
    lines.push(`disclosure states: ${report.statesExplored} explored (details / tabs / aria-expanded)`);
    if (report.droppedStates > 0) {
      lines.push(`  ${YELLOW}! ${report.droppedStates} reveal action(s) beyond the cap were NOT explored${RESET}`);
    }
  }
  if (report.manifestLines > 0) {
    const revealed = report.revealedLines.length > 0 ? `, ${report.revealedLines.length} revealed-only` : "";
    const invisible = report.invisibleLines.length > 0 ? `, ${report.invisibleLines.length} invisible-only` : "";
    const allowed =
      report.allowedInvisibleLines.length > 0 ? `, ${report.allowedInvisibleLines.length} invisible-allowed` : "";
    lines.push(
      `manifest: ${report.manifestLines} line(s), missing ${report.missingLines.length}${invisible}${allowed}${revealed}`,
    );
    for (const r of report.revealedLines) {
      lines.push(
        `  ${DIM}revealed: "${r.line}" ← ${r.state} (hidden by default is fine — do NOT ship it open just for this gate)${RESET}`,
      );
    }
    for (const a of report.allowedInvisibleLines) {
      lines.push(`  ${DIM}invisible-allowed: "${a.line}" (${a.reason} — accepted via --allow-invisible)${RESET}`);
    }
  } else if (imageMode) {
    lines.push(`manifest: none (pass --manifest; --target is not available in --elements mode)`);
  } else {
    lines.push(`manifest: none (pass --manifest, or --target <png> to verify copy against the target pixels)`);
  }
  if (report.forbidLines > 0) {
    lines.push(
      `forbid: ${report.forbidLines} line(s) that must be gone, ${report.forbiddenLines.length} still present`,
    );
    for (const f of report.forbiddenLines) {
      lines.push(`  ${YELLOW}! still present (${f.where}): "${f.line}"${RESET}`);
    }
  }
  if (report.imageReview) {
    const r = report.imageReview;
    lines.push(`target image: ${r.blocks} text block(s) cropped into ${r.sheetFiles.length} sheet(s)`);
    if (r.droppedBlocks > 0) {
      lines.push(`  ${YELLOW}! ${r.droppedBlocks} block(s) beyond the ${r.blocks}-row cap were NOT reviewed${RESET}`);
    }
    if (r.reviewedBy === "vlm") {
      lines.push(`  transcribed by VLM: ${r.mismatches.length} mismatch(es) (details in Issues below)`);
    } else {
      lines.push("");
      lines.push(
        `${BOLD}ACTION REQUIRED — keyless mode:${RESET} read the contact sheet(s) with your own vision and compare each row against the expected text in the worksheet. Any character difference is a copy bug.`,
      );
      lines.push(`  worksheet: ${r.worksheetPath}`);
      for (const f of r.sheetFiles) lines.push(`  sheet: ${f}`);
    }
  }
  if (report.issues.length > 0) {
    lines.push("");
    lines.push("Issues:");
    for (const entry of shown) {
      const icon = entry.tier === "suspect" ? `${RED}x${RESET}` : `${YELLOW}!${RESET}`;
      lines.push(`  ${icon} ${entry.row.kind}: ${entry.row.message}${retuneNote(entry)}`);
    }
  } else if (note === undefined) {
    lines.push("");
    lines.push(`${GREEN}No copy issues detected.${RESET}`);
  }
  if (note) {
    lines.push("");
    lines.push(`${DIM}${note}${RESET}`);
  }
  // Element-rect mode evaluates 3 of 5 rules, one of them partially. A bare "No copy issues
  // detected." would let that read as full coverage, which is the one way this feature can do
  // harm: what a clean result is worth is what it rules out. Printed next to the verdict, not
  // in a footnote — the same call `formatIntegrityReport` makes for image-mode integrity.
  if (coverage.skippedRules && coverage.skippedRules.length > 0) {
    lines.push("");
    lines.push(
      `${YELLOW}Coverage: element-rect mode — ${coverage.skippedRules.length} rule(s) cannot be` +
        ` evaluated without a DOM${RESET}`,
    );
    for (const skipped of coverage.skippedRules) {
      lines.push(`${DIM}  - ${skipped.rule}: ${skipped.reason}${RESET}`);
    }
    if (coverage.inertRules && coverage.inertRules.length > 0) {
      lines.push(`${DIM}  ${coverage.inertRules.length} rule(s) ran with no input to judge:${RESET}`);
      for (const inert of coverage.inertRules) {
        lines.push(`${DIM}  - ${inert.rule}: ${inert.reason}${RESET}`);
      }
    }
    for (const note of coverage.coverageNotes ?? []) {
      lines.push(`${DIM}  * ${note}${RESET}`);
    }
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check copy` is declared in `../gates/copy.gate.ts` and driven by the core runner
 * (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument parsing,
 * `--json`, `--advisory`, the run ledger and the exit code.
 */
