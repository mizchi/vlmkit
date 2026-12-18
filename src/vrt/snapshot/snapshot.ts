#!/usr/bin/env node
/**
 * VRT Snapshot -- capture URLs at multiple viewports, auto-compare with previous
 *
 * Usage:
 *   vlmkit snapshot http://localhost:4156/todomvc --output snapshots/luna/
 *   vlmkit snapshot http://localhost:3000/ http://localhost:3000/luna/ --output snapshots/sol/
 */
import { existsSync } from "node:fs";
import { isCliEntry } from "@mizchi/vlmkit-core/plugin/cli-entry.ts";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { compareScreenshots, generateDiffReport } from "@mizchi/vlmkit-core/heatmap.ts";
import { DIM, RESET, GREEN, RED, YELLOW, CYAN, BOLD, hr } from "@mizchi/vlmkit-core/terminal-colors.ts";
import { applyMask, formatMaskProblems, MaskTally } from "@mizchi/vlmkit-core/mask.ts";
import { appendRunLedger } from "@mizchi/vlmkit-core/run-ledger.ts";
import { approveSnapshotsFromReport } from "./approve.ts";
import { determineSnapshotExitCode } from "../../cli/report-status.ts";
import { parseSnapshotCliArgs, parseSnapshotConfig, type SnapshotConfig } from "../../cli/commands/snapshot.ts";
import {
  extractSnapshotFixTasks,
  formatSnapshotFixPromptJson,
  formatSnapshotFixPromptMarkdown,
  type SnapshotReport,
  type SnapshotReportResult,
} from "@mizchi/vlmkit-markup/heal/fix-prompt.ts";
import {
  buildStabilityHistory,
  buildStabilityReport,
  formatStabilityHistorySummary,
  formatStabilitySummary,
  type StabilityIterationResult,
  type StabilityReport,
} from "./stability.ts";
import { resolveCaptureBackend, type CaptureBackend } from "@mizchi/vlmkit-capture/capturer.ts";
import { framesFromPaths, writeFlipbook, type FlipbookFrame } from "../compare/flipbook.ts";
import type { VrtSnapshot } from "@mizchi/vlmkit-core/types.ts";

const DEFAULT_SNAPSHOT_CONFIG_FILE = "vlmkit.config.json";
const VIEWPORTS = [
  { width: 1280, height: 900, label: "desktop" },
  { width: 375, height: 812, label: "mobile" },
];

interface SnapshotResult extends SnapshotReportResult {
  isNew: boolean;
}

function formatSnapshotUsage(operation?: string): string {
  const files = "  --output <dir>   --config <file>   --label <name>";
  const capture = [files, "  --mask <selectors>   --threshold <number>   --backend local|cloudflare"];
  switch (operation) {
    case "flipbook":
      return [
        "Usage: vlmkit snapshot flipbook <frame1.png> [frame2.png ...] [--out flipbook.html]",
        "  --title <text>   --label <name> (one per frame)   --delay <ms>   --no-loop   --no-autoplay",
        "",
        "With no frames, read snapshot-report.json and write flipbooks for changed entries:",
        "  vlmkit snapshot flipbook [--output <snapshot-dir>] [--label <name>] [--delay <ms>]",
        "  --config <file>   --flipbook-out <dir> (default: flipbooks/ under the snapshot directory)",
      ].join("\n");
    case "approve":
      return [
        "Usage: vlmkit snapshot approve [options]",
        "Replace baselines for all entries in the report, or restrict approval by label.",
        files,
      ].join("\n");
    case "fix-prompt":
      return [
        "Usage: vlmkit snapshot fix-prompt [options]",
        files,
        "  --format markdown|json   --limit <count>   --min-diff <ratio>   --out <path>",
      ].join("\n");
    case "stability":
      return [
        "Usage: vlmkit snapshot stability <html-or-url>... [options]",
        ...capture,
        "  --iterations <count>   --fp-threshold <ratio>   --fail-above-rate <ratio>   --flipbook",
      ].join("\n");
    case "stability-history":
      return "Usage: vlmkit snapshot stability-history <stability-report.json>... [--out <path>]";
  }

  return [
    "Usage: vlmkit snapshot <html-or-url>... [options]",
    "Save a baseline on the first run and compare later runs. Omit inputs to use configured routes.",
    "",
    "Capture:",
    ...capture,
    "",
    "CI (changes are reported without failing by default):",
    "  --fail-on-diff           Fail on any difference",
    "  --max-diff-ratio <n>     Allow up to n per viewport instead of --fail-on-diff",
    "  --fail-on-new-baseline   Fail after writing a new baseline",
    "",
    "Related commands (append --help for options):",
    "  vlmkit snapshot approve            Replace reviewed baselines",
    "  vlmkit snapshot fix-prompt         Prepare a repair prompt",
    "  vlmkit snapshot stability          Measure noise across repeated captures",
    "  vlmkit snapshot stability-history  Compare stability reports",
    "  vlmkit snapshot flipbook           Play PNGs or review snapshot differences",
    "  vlmkit snapshot strip              Combine frames into one image",
    "  vlmkit snapshot storyboard         Summarize states and events across frames",
    "  vlmkit snapshot record-har         Record network responses for replay",
    "  vlmkit snapshot report             Summarize a snapshot report",
  ].join("\n");
}

function findSnapshotConfigPath(cliArgs: readonly string[], cwd: string): string | undefined {
  for (let i = 0; i < cliArgs.length; i++) {
    if (cliArgs[i] === "--config") {
      const value = cliArgs[i + 1];
      if (!value) {
        throw new Error("Missing value for --config");
      }
      return resolve(cwd, value);
    }
  }

  const defaultPath = resolve(cwd, DEFAULT_SNAPSHOT_CONFIG_FILE);
  return existsSync(defaultPath) ? defaultPath : undefined;
}

async function loadSnapshotConfigForCli(
  cliArgs: readonly string[],
  cwd: string,
): Promise<{
  config: SnapshotConfig;
  configPath?: string;
}> {
  const configPath = findSnapshotConfigPath(cliArgs, cwd);
  if (!configPath) {
    return { config: {} };
  }

  const raw = await readFile(configPath, "utf-8");
  const config = parseSnapshotConfig(raw);
  if (config.outputDir && !config.outputDir.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(config.outputDir)) {
    config.outputDir = resolve(dirname(configPath), config.outputDir);
  }
  return { config, configPath };
}

async function approve(options: { outputDir: string; labels: string[]; configPath?: string }) {
  const reportPath = join(options.outputDir, "snapshot-report.json");
  let result: Awaited<ReturnType<typeof approveSnapshotsFromReport>>;
  try {
    result = await approveSnapshotsFromReport(reportPath, options.labels);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`No snapshot report found at ${reportPath}. Run \`vlmkit snapshot <url...>\` first.`);
    }
    throw error;
  }

  console.log();
  console.log(`${BOLD}${CYAN}Snapshot Approve${RESET}`);
  console.log(`  ${DIM}Output: ${options.outputDir}${RESET}`);
  if (options.configPath) {
    console.log(`  ${DIM}Config: ${options.configPath}${RESET}`);
  }
  if (options.labels.length > 0) {
    console.log(`  ${DIM}Labels: ${options.labels.join(", ")}${RESET}`);
  }
  console.log();
  for (const entry of result.entries) {
    console.log(`  ${GREEN}${entry.label}${RESET} ${DIM}${entry.viewport}${RESET}`);
  }
  console.log();
  console.log(`  ${GREEN}Approved baselines:${RESET} ${result.updated}`);
  console.log(`  ${DIM}Report: ${reportPath}${RESET}`);
  console.log();
}

async function readSnapshotReport(outputDir: string): Promise<SnapshotReport> {
  const reportPath = join(outputDir, "snapshot-report.json");
  try {
    return JSON.parse(await readFile(reportPath, "utf-8")) as SnapshotReport;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`No snapshot report found at ${reportPath}. Run \`vlmkit snapshot <url...>\` first.`);
    }
    throw error;
  }
}

async function runFixPrompt(options: {
  outputDir: string;
  labels: string[];
  fixPrompt: { format: "markdown" | "json"; limit?: number; minDiffRatio: number; outPath?: string };
  configPath?: string;
}) {
  const report = await readSnapshotReport(options.outputDir);
  const tasks = extractSnapshotFixTasks(report, {
    labels: options.labels,
    minDiffRatio: options.fixPrompt.minDiffRatio,
    outputDir: options.outputDir,
  });

  const output =
    options.fixPrompt.format === "json"
      ? formatSnapshotFixPromptJson(tasks)
      : formatSnapshotFixPromptMarkdown(tasks, {
          relativeTo: options.outputDir,
          limit: options.fixPrompt.limit,
        });

  if (options.fixPrompt.outPath) {
    const outPath = resolve(options.fixPrompt.outPath);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, output);
    console.log();
    console.log(`${BOLD}${CYAN}Snapshot Fix Prompt${RESET}`);
    console.log(`  ${DIM}Tasks: ${tasks.length}${RESET}`);
    console.log(`  ${DIM}Output: ${outPath}${RESET}`);
    if (options.configPath) {
      console.log(`  ${DIM}Config: ${options.configPath}${RESET}`);
    }
    console.log();
  } else {
    process.stdout.write(output);
    if (!output.endsWith("\n")) process.stdout.write("\n");
  }
}

async function runStability(options: {
  urls: string[];
  labels: string[];
  outputDir: string;
  threshold: number;
  maskSelectors: string[];
  iterations: number;
  failAboveRate?: number;
  fpThreshold: number;
  configPath?: string;
  backend: CaptureBackend;
  flipbook?: boolean;
}) {
  if (options.urls.length === 0) {
    throw new Error(
      "No URLs provided for stability run. Pass URLs directly or configure routes in vlmkit.config.json.",
    );
  }

  await mkdir(options.outputDir, { recursive: true });

  console.log();
  console.log(`${BOLD}${CYAN}Snapshot Stability${RESET}`);
  console.log(
    `  ${DIM}URLs: ${options.urls.length} | Iterations: ${options.iterations} | Output: ${options.outputDir}${RESET}`,
  );
  console.log(`  ${DIM}Threshold: ${options.threshold} | Backend: ${options.backend.label}${RESET}`);
  if (options.configPath) {
    console.log(`  ${DIM}Config: ${options.configPath}${RESET}`);
  }
  if (options.maskSelectors.length > 0) {
    console.log(`  ${DIM}Mask: ${options.maskSelectors.join(", ")}${RESET}`);
  }
  console.log();

  const browser = await options.backend.launch();
  const iterations: StabilityIterationResult[] = [];
  // Accumulated across pages × viewports: an invalid selector is said once, and
  // "matched nothing" is only worth saying for a selector that matched nothing anywhere.
  const maskTally = new MaskTally();

  try {
    for (let iter = 0; iter < options.iterations; iter++) {
      console.log(`  ${BOLD}Iteration ${iter + 1}/${options.iterations}${RESET}`);

      for (const [index, url] of options.urls.entries()) {
        const label = options.labels[index]!;

        for (const vp of VIEWPORTS) {
          const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
          await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
          maskTally.add(await applyMask(page, options.maskSelectors));
          for (const bad of maskTally.takeNewInvalid()) {
            console.log(`  ${YELLOW}warn: --mask ${bad} is not valid CSS — it masks nothing.${RESET}`);
          }

          const currentPath =
            iter === 0
              ? join(options.outputDir, `${label}-${vp.label}-baseline.png`)
              : join(options.outputDir, `${label}-${vp.label}-iter${iter}.png`);
          await page.screenshot({ path: currentPath, fullPage: true });
          await page.close();

          if (iter === 0) {
            iterations.push({
              iteration: 0,
              url,
              label,
              viewport: vp.label,
              diffRatio: 0,
            });
            continue;
          }

          const baselinePath = join(options.outputDir, `${label}-${vp.label}-baseline.png`);
          const snap: VrtSnapshot = {
            testId: `${label}-${vp.label}-iter${iter}`,
            testTitle: `${label} ${vp.label} iter ${iter}`,
            projectName: "stability",
            screenshotPath: currentPath,
            baselinePath,
            status: "changed",
          };
          const diff = await compareScreenshots(snap, { outputDir: options.outputDir, threshold: options.threshold });
          const diffRatio = diff?.diffRatio ?? 0;
          const report =
            diffRatio > 0
              ? await generateDiffReport(snap, {
                  outputDir: options.outputDir,
                  detectShift: true,
                  threshold: options.threshold,
                })
              : null;
          const globalShift = report?.globalShift ?? 0;
          const compensatedDiffRatio = report ? report.compensatedDiffCount / report.totalPixels : diffRatio;

          const color = diffRatio === 0 ? GREEN : diffRatio < 0.01 ? YELLOW : RED;
          const pct = (diffRatio * 100).toFixed(2);
          console.log(
            `    ${label}/${vp.label}: ${color}${pct}%${RESET}` +
              (globalShift !== 0 ? ` ${DIM}(shift ${globalShift > 0 ? "+" : ""}${globalShift}px)${RESET}` : ""),
          );

          iterations.push({
            iteration: iter,
            url,
            label,
            viewport: vp.label,
            diffRatio,
            compensatedDiffRatio,
            globalShift,
            shiftOnly: report?.shiftOnly ?? false,
          });
        }
      }
    }
  } finally {
    await options.backend.close(browser);
  }

  // The `Mask: <selectors>` line above claims every selector was applied. Say where that
  // claim did not hold, once, now that every page has been seen.
  const maskProblems = formatMaskProblems(maskTally.takeNewInvalid(), maskTally.neverMatched());
  if (maskProblems) console.log(`  ${YELLOW}warn: --mask ${maskProblems}${RESET}`);

  const report = buildStabilityReport({
    iterations: options.iterations,
    urls: options.urls,
    threshold: options.fpThreshold,
    results: iterations,
  });

  console.log();
  hr();
  console.log();
  console.log(formatStabilitySummary(report));
  console.log();

  const reportPath = join(options.outputDir, "stability-report.json");
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(`  ${DIM}Report: ${reportPath}${RESET}`);

  if (options.flipbook) {
    const flipDir = join(options.outputDir, "flipbooks");
    await mkdir(flipDir, { recursive: true });
    // Group iterations by (label, viewport). iteration 0 → baseline.png.
    const groups = new Map<string, FlipbookFrame[]>();
    for (const r of iterations) {
      const key = `${r.label}::${r.viewport}`;
      const frame: FlipbookFrame =
        r.iteration === 0
          ? {
              path: join(options.outputDir, `${r.label}-${r.viewport}-baseline.png`),
              label: "iter 0",
              sublabel: "baseline",
            }
          : {
              path: join(options.outputDir, `${r.label}-${r.viewport}-iter${r.iteration}.png`),
              label: `iter ${r.iteration}`,
              sublabel: `${(r.diffRatio * 100).toFixed(2)}% diff`,
            };
      const list = groups.get(key);
      if (list) list.push(frame);
      else groups.set(key, [frame]);
    }
    for (const [key, frames] of groups) {
      const [label, viewport] = key.split("::") as [string, string];
      const safe = `${label}-${viewport}-stability`.replace(/[/\\:]/g, "_");
      const outPath = join(flipDir, `${safe}.html`);
      await writeFlipbook(outPath, frames, {
        title: `${label} / ${viewport} (${options.iterations} iterations)`,
      });
    }
    console.log(`  ${DIM}Flipbooks: ${groups.size} written to ${flipDir}${RESET}`);
  }
  console.log();

  // Returned, not assigned: a helper that reaches for `process.exitCode` fails the
  // whole process, including a test runner that called it to check this very branch.
  if (options.failAboveRate !== undefined && report.overallFalsePositiveRate > options.failAboveRate) {
    console.log(
      `  ${RED}FP rate ${(report.overallFalsePositiveRate * 100).toFixed(2)}% exceeds --fail-above-rate ${(options.failAboveRate * 100).toFixed(2)}%${RESET}`,
    );
    console.log();
    return 1;
  }
  return 0;
}

async function runStabilityHistory(options: { reportPaths: string[]; outPath?: string }) {
  const inputs = [];
  for (const reportPath of options.reportPaths) {
    const raw = await readFile(reportPath, "utf-8");
    inputs.push({
      reportPath,
      report: JSON.parse(raw) as StabilityReport,
    });
  }

  const history = buildStabilityHistory(inputs);
  const summary = formatStabilityHistorySummary(history);
  if (options.outPath) {
    const outPath = resolve(options.outPath);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, summary);
    console.log();
    console.log(`${BOLD}${CYAN}Snapshot Stability History${RESET}`);
    console.log(`  ${DIM}Reports: ${options.reportPaths.length}${RESET}`);
    console.log(`  ${DIM}Output: ${outPath}${RESET}`);
    console.log();
    return;
  }

  process.stdout.write(summary);
  if (!summary.endsWith("\n")) process.stdout.write("\n");
}

async function runDiffFlipbook(options: {
  outputDir: string;
  labels: string[];
  delayMs: number;
  flipbookOutDir?: string;
  configPath?: string;
}) {
  const report = await readSnapshotReport(options.outputDir);
  const tasks = extractSnapshotFixTasks(report, { labels: options.labels, outputDir: options.outputDir });
  const baseOut = options.flipbookOutDir ?? join(options.outputDir, "flipbooks");
  await mkdir(baseOut, { recursive: true });

  const generated: string[] = [];
  for (const { label, viewport, paths, diffRatio } of tasks) {
    const frames: FlipbookFrame[] = [
      { path: paths.baseline, label: "baseline", sublabel: "saved baseline" },
      { path: paths.current, label: "current", sublabel: `${(diffRatio * 100).toFixed(2)}% diff` },
    ];
    if (paths.heatmap) {
      frames.push({ path: paths.heatmap, label: "heatmap", sublabel: "pixel diff overlay" });
    }
    const safeName = `${label}-${viewport}`.replace(/[/\\:]/g, "_");
    const { outPath } = await writeFlipbook(join(baseOut, `${safeName}.html`), frames, {
      title: `${label} / ${viewport}`,
      delayMs: options.delayMs,
    });
    generated.push(outPath);
  }

  console.log();
  console.log(`${BOLD}${CYAN}Snapshot Diff Flipbooks${RESET}`);
  console.log(`  ${DIM}Output: ${baseOut}${RESET}`);
  console.log(`  ${DIM}Generated: ${generated.length}${RESET}`);
  if (options.configPath) console.log(`  ${DIM}Config: ${options.configPath}${RESET}`);
  for (const g of generated) console.log(`  ${GREEN}${g}${RESET}`);
  if (generated.length === 0) {
    console.log(`  ${YELLOW}No entries with non-zero diff — nothing to render.${RESET}`);
  }
  console.log();
}

/**
 * `vlmkit snapshot` end to end.
 *
 * Exported, argv-taking, exit-code-returning — the same shape every gate has, and
 * for the same three reasons. This was a bare `main()` reading `process.argv` and
 * assigning `process.exitCode` until v7, which made 318 statements of a shipped
 * command reachable only by spawning a subprocess:
 *
 *   1. **argv is an argument**, so a caller can drive a mode without building a
 *      command line and re-parsing it.
 *   2. **the exit code is RETURNED**, never assigned. A test that ran this
 *      in-process would otherwise inherit the failure — `process.exitCode` is the
 *      whole process's, and a snapshot that legitimately reports a regression
 *      would fail the test suite that asked it to.
 *   3. **cwd is an argument**, because `process.chdir` is process-wide and vitest
 *      runs files in shared workers. A test needing a temp directory cannot use it
 *      without corrupting whatever runs alongside.
 */
export async function runSnapshotCli(cliArgs: readonly string[], options: { cwd?: string } = {}): Promise<number> {
  if (cliArgs.length === 0 || cliArgs.includes("--help") || cliArgs.includes("-h") || cliArgs[0] === "help") {
    console.log(formatSnapshotUsage(cliArgs[0]));
    return cliArgs.length === 0 ? 1 : 0;
  }

  const cwd = options.cwd ?? process.cwd();
  // Frame sequences do not require a project or a valid capture configuration.
  const standalone = cliArgs[0] === "flipbook" ? parseSnapshotCliArgs(cliArgs, {}, cwd) : undefined;
  const { config, configPath } =
    standalone?.flipbook?.kind === "frames"
      ? { config: {}, configPath: undefined }
      : await loadSnapshotConfigForCli(cliArgs, cwd);
  const parsed = standalone && !configPath ? standalone : parseSnapshotCliArgs(cliArgs, config, cwd);

  if (parsed.flipbook?.kind === "frames") {
    const { paths, out, title, delayMs, autoplay, loop } = parsed.flipbook;
    const frames = framesFromPaths(
      paths.map((p) => resolve(cwd, p)),
      parsed.labels,
    );
    for (const [i, frame] of frames.entries()) {
      if (!existsSync(frame.path)) throw new Error(`Frame not found: ${paths[i]}`);
    }
    const result = await writeFlipbook(resolve(cwd, out), frames, { title, delayMs, autoplay, loop });
    console.log(`${BOLD}${CYAN}Flipbook${RESET}`);
    console.log(`  ${DIM}Frames: ${result.frameCount}${RESET}`);
    console.log(`  ${DIM}Size: ${(result.bytes / 1024).toFixed(1)} KB${RESET}`);
    console.log(`  ${GREEN}${result.outPath}${RESET}`);
    return 0;
  }

  const outputDir = resolve(cwd, parsed.outputDir);

  if (parsed.mode === "approve") {
    await approve({ outputDir, labels: parsed.labels, configPath });
    return 0;
  }

  if (parsed.mode === "fix-prompt") {
    await runFixPrompt({
      outputDir,
      labels: parsed.labels,
      fixPrompt: parsed.fixPrompt!,
      configPath,
    });
    return 0;
  }

  if (parsed.flipbook?.kind === "report") {
    await runDiffFlipbook({
      outputDir,
      labels: parsed.labels,
      delayMs: parsed.flipbook.delayMs,
      flipbookOutDir: parsed.flipbook.outDir && resolve(cwd, parsed.flipbook.outDir),
      configPath,
    });
    return 0;
  }

  if (parsed.mode === "stability-history") {
    await runStabilityHistory({
      reportPaths: parsed.urls,
      outPath: parsed.stabilityHistory?.outPath,
    });
    return 0;
  }

  const { backend: captureBackend, source: backendSource } = resolveCaptureBackend({
    backendFlag: parsed.backend,
  });

  if (parsed.mode === "stability") {
    return runStability({
      urls: parsed.urls,
      labels: parsed.labels,
      outputDir,
      threshold: parsed.threshold,
      maskSelectors: parsed.maskSelectors,
      iterations: parsed.stability!.iterations,
      failAboveRate: parsed.stability!.failAboveRate,
      fpThreshold: parsed.stability!.fpThreshold,
      configPath,
      backend: captureBackend,
      flipbook: parsed.stability!.flipbook,
    });
  }

  const urls = parsed.urls;
  if (urls.length === 0) {
    console.log(formatSnapshotUsage(cliArgs[0]));
    throw new Error("No snapshot URLs provided. Pass URLs directly or configure routes in vlmkit.config.json.");
  }
  const labels = parsed.labels;

  await mkdir(outputDir, { recursive: true });

  console.log();
  console.log(`${BOLD}${CYAN}╔════════════════════════════════════════════════════════════════════════╗${RESET}`);
  console.log(`${BOLD}${CYAN}║  VRT Snapshot                                                        ║${RESET}`);
  console.log(`${BOLD}${CYAN}╚════════════════════════════════════════════════════════════════════════╝${RESET}`);
  console.log(
    `  ${DIM}URLs: ${urls.length} | Viewports: ${VIEWPORTS.map((v) => v.label).join(", ")} | Output: ${outputDir}${RESET}`,
  );
  console.log(
    `  ${DIM}Threshold: ${parsed.threshold} | Backend: ${captureBackend.label}${backendSource === "default" ? "" : ` (${backendSource})`}${RESET}`,
  );
  if (configPath) {
    console.log(`  ${DIM}Config: ${configPath}${RESET}`);
  }
  if (parsed.maskSelectors.length > 0) {
    console.log(`  ${DIM}Mask: ${parsed.maskSelectors.join(", ")}${RESET}`);
  }
  console.log();

  const browser = await captureBackend.launch();
  const results: SnapshotResult[] = [];
  const maskTally = new MaskTally();

  try {
    for (const [index, url] of urls.entries()) {
      const label = labels[index]!;
      console.log(`  ${BOLD}${label}${RESET} ${DIM}(${url})${RESET}`);

      for (const vp of VIEWPORTS) {
        const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
        await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
        maskTally.add(await applyMask(page, parsed.maskSelectors));
        for (const bad of maskTally.takeNewInvalid()) {
          console.log(`  ${YELLOW}warn: --mask ${bad} is not valid CSS — it masks nothing.${RESET}`);
        }

        const currentPath = join(outputDir, `${label}-${vp.label}-current.png`);
        await page.screenshot({ path: currentPath, fullPage: true });

        // Save HTML on first viewport only
        if (vp === VIEWPORTS[0]) {
          const html = await page.content();
          await writeFile(join(outputDir, `${label}.html`), html);
        }

        await page.close();

        // Check for previous baseline
        const baselinePath = join(outputDir, `${label}-${vp.label}-baseline.png`);
        let hasBaseline = false;
        try {
          await access(baselinePath);
          hasBaseline = true;
        } catch {
          /* no baseline */
        }

        if (hasBaseline) {
          const snap: VrtSnapshot = {
            testId: `${label}-${vp.label}`,
            testTitle: `${label} ${vp.label}`,
            projectName: "snapshot",
            screenshotPath: currentPath,
            baselinePath,
            status: "changed",
          };
          const diff = await compareScreenshots(snap, { outputDir, threshold: parsed.threshold });
          const diffRatio = diff?.diffRatio ?? 0;

          // Shift detection for enhanced analysis
          const report =
            diffRatio > 0
              ? await generateDiffReport(snap, { outputDir, detectShift: true, threshold: parsed.threshold })
              : null;
          const globalShift = report?.globalShift ?? 0;
          const compensatedDiffRatio = report ? report.compensatedDiffCount / report.totalPixels : diffRatio;
          const shiftOnly = report?.shiftOnly ?? false;

          let diffStr: string;
          if (diffRatio === 0) {
            diffStr = `${GREEN}0.0%${RESET}`;
          } else if (globalShift !== 0) {
            const rawPct = (diffRatio * 100).toFixed(2);
            const compPct = (compensatedDiffRatio * 100).toFixed(2);
            const color = compensatedDiffRatio < 0.01 ? YELLOW : RED;
            diffStr = `${color}${compPct}%${RESET} ${DIM}(raw ${rawPct}%, shift ${globalShift > 0 ? "+" : ""}${globalShift}px)${RESET}`;
          } else {
            diffStr = `${diffRatio < 0.01 ? YELLOW : RED}${(diffRatio * 100).toFixed(2)}%${RESET}`;
          }

          console.log(`    ${vp.label.padEnd(10)} ${diffStr}`);
          results.push({
            url,
            label,
            viewport: vp.label,
            screenshotPath: currentPath,
            baselinePath,
            diffRatio,
            isNew: false,
            globalShift,
            compensatedDiffRatio,
            shiftOnly,
          });
        } else {
          // First run: promote current to baseline
          await copyFile(currentPath, baselinePath);
          console.log(`    ${vp.label.padEnd(10)} ${DIM}(new baseline)${RESET}`);
          results.push({ url, label, viewport: vp.label, screenshotPath: currentPath, isNew: true });
        }
      }
    }
  } finally {
    await captureBackend.close(browser);
  }

  // Summary
  console.log();
  hr();
  console.log();

  // Above the diff numbers, because a mask that did not apply is the reason some of them
  // are non-zero — and the run's `Mask:` line claimed otherwise.
  const maskProblems = formatMaskProblems(maskTally.takeNewInvalid(), maskTally.neverMatched());
  if (maskProblems) {
    console.log(`  ${YELLOW}warn: --mask ${maskProblems}${RESET}`);
    console.log();
  }

  const compared = results.filter((r) => !r.isNew);
  const newBaselines = results.filter((r) => r.isNew);
  const falsePositives = compared.filter((r) => (r.diffRatio ?? 0) > 0);

  if (newBaselines.length > 0) {
    console.log(`  ${DIM}New baselines: ${newBaselines.length}${RESET}`);
  }
  if (compared.length > 0) {
    const fpRate = ((falsePositives.length / compared.length) * 100).toFixed(1);
    console.log(`  Compared: ${compared.length} | Diff > 0: ${falsePositives.length} (${fpRate}%)`);
    if (falsePositives.length > 0) {
      for (const fp of falsePositives) {
        console.log(`    ${RED}${fp.label} ${fp.viewport}: ${((fp.diffRatio ?? 0) * 100).toFixed(2)}%${RESET}`);
      }
    } else {
      console.log(`  ${GREEN}All snapshots match baseline${RESET}`);
    }
  }

  const exitStatus = determineSnapshotExitCode(results, {
    failOnDiff: parsed.failOnDiff,
    failOnNewBaseline: parsed.failOnNewBaseline,
    maxDiffRatio: parsed.maxDiffRatio,
  });

  // Ledger: snapshot is one of the headline tools, so a "verified" claim
  // that rests on it has to be auditable like every other gate. The
  // worst per-viewport diff is the headline; `verdict` mirrors the
  // integrity gate's vocabulary so grepping one field works across tools.
  const worstDiff = compared.reduce((max, r) => Math.max(max, r.diffRatio ?? 0), 0);
  appendRunLedger({
    tool: "snapshot",
    source: urls.join(" "),
    headline: {
      verdict: exitStatus.exitCode === 0 ? "clean" : "defects",
      captured: results.length,
      newBaselines: newBaselines.length,
      compared: compared.length,
      changed: falsePositives.length,
      worstDiffRatio: Number(worstDiff.toFixed(6)),
    },
  });

  // Write JSON summary
  await writeFile(
    join(outputDir, "snapshot-report.json"),
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        urls,
        labels,
        options: {
          threshold: parsed.threshold,
          failOnDiff: parsed.failOnDiff,
          failOnNewBaseline: parsed.failOnNewBaseline,
          maxDiffRatio: parsed.maxDiffRatio ?? null,
          configPath: configPath ?? null,
        },
        results,
        exitStatus,
      },
      null,
      2,
    ),
  );

  console.log();
  console.log(`  ${DIM}Report: ${join(outputDir, "snapshot-report.json")}${RESET}`);
  if (exitStatus.reasons.length > 0) {
    console.log();
    console.log(`  ${RED}Snapshot failed:${RESET}`);
    for (const reason of exitStatus.reasons) {
      console.log(`    ${RED}- ${reason}${RESET}`);
    }
    console.log();
    return exitStatus.exitCode;
  }
  console.log();
  return 0;
}

if (isCliEntry(import.meta.url, "snapshot")) {
  // The guard owns `process.exitCode`; the function above only reports what it
  // should be. Assigning rather than `process.exit` so buffered stdout still
  // flushes — the defect `applyGateExit` exists for.
  runSnapshotCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
