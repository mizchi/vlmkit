#!/usr/bin/env node
/**
 * `check integrity` — the browser half: sweep viewports, run the in-page
 * collectors, and hand what they return to the judges.
 *
 * The defect classes (A1-A13), every finding type and every pure judge live in
 * `@mizchi/vlmkit-judge/integrity.ts`, which runs on collected candidates and
 * never on a page. They are re-exported here so every existing import keeps working.
 *
 * CLI:
 *   vlmkit check integrity <html-or-url> [--viewports 1280,768,375] [--json]
 */
import { PNG } from "pngjs";
import { withAuthState } from "@mizchi/vlmkit-core/auth-state.ts";
import { applyAllowRules, type IntegrityAllowRule } from "./integrity-exemption.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { applyHar, settlePage, sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";
import { applyColorScheme, type ColorScheme } from "@mizchi/vlmkit-core/page-load.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import { extractComponentsFromRgba } from "../component/component-bbox.ts";
import { analyzeScrollSamples, COLLECT_SCROLL_SCRIPT, type ScrollScanInput } from "./scroll-scan.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { formatInstant } from "@mizchi/vlmkit-judge/frames.ts";
import { tierByPersistence } from "@mizchi/vlmkit-judge/persistence.ts";
import { sampleIntegrityTimeline } from "./integrity-timeline.ts";
import {
  classifyRuntimeEvents,
  classifyRuntimeParty,
  correlateRuntimeEvents,
  findOccludedText,
  findTextCollisions,
  firstStackUrl,
  judgeAlignment,
  judgeClippedText,
  judgeCollapsedContainers,
  judgeNetworkFailures,
  judgeProtrusions,
  judgeRender,
  judgeResources,
  judgeTextContrast,
  judgeUnstyled,
  measureInkRatio,
  textContrastCandidates,
  type AlignmentGroup,
  type ClipCandidate,
  type CollapseCandidate,
  type IntegrityExemption,
  type IntegrityFinding,
  type IntegrityReport,
  type IntegrityTimeline,
  type IntegrityTimelineRow,
  type IntegrityTextBlock,
  type IntegrityViewportStats,
  type NetworkFailure,
  type OcclusionCandidate,
  type ProtrusionCandidate,
  type ResourceSample,
  type RuntimeEvent,
  type StyleFingerprint,
  type TextCollisionOptions,
  type TextContrastSample,
} from "@mizchi/vlmkit-judge/integrity.ts";

import {
  DEFAULT_INTEGRITY_VIEWPORTS,
  integrityFindingKey,
  COLLECT_OCCLUSIONS,
  COLLECT_INTEGRITY_TEXT,
  COLLECT_CLIP_CANDIDATES,
  COLLECT_COLLAPSE_CANDIDATES,
  COLLECT_RESOURCES,
  COLLECT_PROTRUSIONS,
  COLLECT_TEXT_CONTRAST,
  COLLECT_ALIGN_GROUPS,
  COLLECT_STYLE_FINGERPRINT,
} from "./integrity-measurement.ts";

export * from "@mizchi/vlmkit-judge/integrity.ts";

export {
  DEFAULT_INTEGRITY_VIEWPORTS,
  COLLECT_OCCLUSIONS,
  COLLECT_INTEGRITY_TEXT,
  COLLECT_CLIP_CANDIDATES,
  COLLECT_COLLAPSE_CANDIDATES,
  COLLECT_RESOURCES,
  COLLECT_PROTRUSIONS,
  COLLECT_TEXT_CONTRAST,
  COLLECT_ALIGN_GROUPS,
  COLLECT_STYLE_FINGERPRINT,
} from "./integrity-measurement.ts";

// ---------------------------------------------------------------------------
// Runner

export interface IntegrityOptions {
  /**
   * Set when the gate ran in image mode (`--elements`, optionally `--image`): no DOM, no
   * browser, rules judged from element rects and frame pixels. See `integrity-image.ts`.
   *
   * Declared here rather than as a separate options type because the gate has one
   * `parse` and one `run`, and splitting the type would mean two gates in the registry
   * for what is one command with two input adapters.
   */
  imageMode?: {
    elementsPath: string;
    imagePath?: string;
    maxFindings?: number;
    viewport?: number;
  };
  /**
   * Playwright storage-state file so gates can measure pages behind a
   * login. Falls back to VLMKIT_STORAGE_STATE. See auth-state.ts.
   */
  storageState?: string;
  source: string;
  /** Playwright navigation milestone. Defaults to networkidle. */
  waitUntil?: "domcontentloaded" | "load" | "networkidle";
  /** Navigation timeout in milliseconds. Defaults to 30000. */
  timeout?: number;
  /** Replay network responses from a Playwright HAR for deterministic URL gates. */
  har?: string;
  /** Sweep widths (default 1280, 768, 375). */
  viewports?: { width: number; height: number }[];
  maxFindings?: number;
  collision?: TextCollisionOptions;
  /**
   * User-declared exemptions for intentional patterns. Matched findings move
   * into `exempted` with the caller's reason; see integrity-exemption.ts.
   */
  allow?: readonly IntegrityAllowRule[];
  /**
   * Also judge the page across its motion (`integrity-timeline.ts`): at `at` (ms of page time)
   * or, when that is empty, at each animation's start / middle / end plus a coarse grid. With
   * `frames`, each instant is also captured into `<frames>/<width>/` as a `vlmkit-frames/1` sequence.
   */
  timeline?: { at?: readonly number[]; frames?: string };
  /** Load every page with prefers-reduced-motion: reduce emulated. */
  reducedMotion?: boolean;
  /** Load every page with this prefers-color-scheme emulated (`--color-scheme`). */
  colorScheme?: ColorScheme;
}

export async function runIntegrityCheck(options: IntegrityOptions): Promise<IntegrityReport> {
  // Sorted widest-first, whatever order the caller gave. Findings are deduped
  // across the sweep, so the retained one used to be whichever width came
  // first: `--viewports 375,768,1280` attributed a page-wide defect to 375 and
  // `1280,768,375` to 1280. That made `--allow "...@1280"` silently
  // order-dependent, and read as "mobile only" for something present everywhere.
  const viewports = [...(options.viewports ?? DEFAULT_INTEGRITY_VIEWPORTS)].sort((a, b) => b.width - a.width);
  const findings: IntegrityFinding[] = [];
  const exempted: IntegrityExemption[] = [];
  const stats: IntegrityViewportStats[] = [];
  const timelineInstants: IntegrityTimeline["instants"] = [];
  const timelineTransient: IntegrityTimelineRow[] = [];
  let timelineHeld = 0;
  const timelineFrames: NonNullable<IntegrityTimeline["frames"]> = [];
  // key -> the retained finding, so a repeat at a narrower width records its
  // width instead of being dropped without trace.
  const seen = new Map<string, IntegrityFinding>();
  const push = (list: IntegrityFinding[]) => {
    for (const f of list) {
      const key = integrityFindingKey(f);
      const existing = seen.get(key);
      if (existing) {
        existing.viewports ??= [existing.viewport];
        if (!existing.viewports.includes(f.viewport)) existing.viewports.push(f.viewport);
        continue;
      }
      seen.set(key, f);
      findings.push(f);
    }
  };

  await withBrowser(async (browser) => {
    const url = sourceToUrl(options.source);
    for (let vi = 0; vi < viewports.length; vi++) {
      const viewport = viewports[vi]!;
      const page = await browser.newPage(withAuthState({ viewport }, options.storageState));
      // Round 9: tiles a reduce rule left at opacity 0 were invisible text no gate could reach.
      if (options.reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });
      await applyColorScheme(page, options.colorScheme);
      // Through `applyHar`, not a local `routeFromHAR`: the shared helper reads the
      // recording and can therefore tell a request the fixture never held from a
      // resource the page actually broke. Without that, an out-of-date HAR reads as
      // a page full of broken resources — v5's CI agent: "a new endpoint absent from
      // the HAR is *aborted*, surfacing as a broken-resource **defect** rather than
      // 'your fixture is out of date'."
      const harReplay = await applyHar(page, options.har);
      const events: RuntimeEvent[] = [];
      const netFailures: NetworkFailure[] = [];
      let loaded = false;
      page.on("load", () => {
        loaded = true;
      });
      page.on("pageerror", (err) => {
        // The stack's first frame, so a throw from inside a vendor bundle is attributed to
        // the vendor rather than to the page that loaded it.
        const sourceUrl = firstStackUrl(err?.stack);
        events.push({
          type: "pageerror",
          text: String(err?.message ?? err).slice(0, 200),
          phase: loaded ? "post-load" : "construction",
          ...(sourceUrl !== undefined ? { sourceUrl } : {}),
          party: classifyRuntimeParty(sourceUrl, url),
        });
      });
      page.on("console", (msg) => {
        if (msg.type() !== "error") return;
        const text = msg.text().slice(0, 200);
        // The browser logs "Failed to load resource" for a request `--har` aborted,
        // and that console line carries no URL — so it would be reported as the
        // page's own JS error while the request itself is correctly blamed on the
        // fixture. Only skipped when there IS a fixture miss to explain it, so a real
        // broken resource on a HAR-less run still reports.
        if (harReplay && harReplay.misses().length > 0 && /Failed to load resource/i.test(text)) return;
        // `msg.location().url` is the script the console.error was called from — and for
        // the browser's own resource notices it is the URL that failed, which is what
        // `correlateRuntimeEvents` matches against the wire to drop the echo.
        const sourceUrl = msg.location()?.url || undefined;
        events.push({
          type: "console-error",
          text,
          phase: loaded ? "post-load" : "construction",
          ...(sourceUrl !== undefined ? { sourceUrl } : {}),
          party: classifyRuntimeParty(sourceUrl, url),
        });
      });
      const pageOrigin = (() => {
        try {
          return new URL(url).origin;
        } catch {
          return "";
        }
      })();
      const originOf = (u: string) => {
        try {
          return new URL(u).origin;
        } catch {
          return pageOrigin;
        }
      };
      page.on("requestfailed", (req) => {
        netFailures.push({
          url: req.url(),
          resourceType: req.resourceType(),
          reason: req.failure()?.errorText ?? "failed",
          crossOrigin: originOf(req.url()) !== pageOrigin,
          ...(harReplay?.isMiss(req.url()) ? { harMiss: true } : {}),
        });
      });
      page.on("response", (res) => {
        if (!res.ok() && res.status() >= 400) {
          netFailures.push({
            url: res.url(),
            resourceType: res.request().resourceType(),
            reason: `HTTP ${res.status()}`,
            crossOrigin: originOf(res.url()) !== pageOrigin,
          });
        }
      });
      await page.goto(url, {
        waitUntil: options.waitUntil ?? "networkidle",
        timeout: options.timeout ?? 30000,
      });
      // `settlePage`, not a hand-rolled pair, and the reason this gate needs all three parts is
      // worth keeping at the call site: network idle is not font-ready — with `font-display: swap`
      // the text reflows AFTER idle, so every geometry probe below would measure fallback metrics
      // on some runs and webfont metrics on others, which is the exact non-determinism this gate
      // promises not to have. The trailing 250ms is what lets a post-load timer throw before
      // anything is judged. Cheap when there are no webfonts: an already-resolved promise.
      await settlePage(page, 250);

      // Never report on a URL we did not measure. An auth-walled route
      // 302s to /login and everything below would judge the login page —
      // previously yielding a CLEAN verdict for a page that never
      // rendered. Fail, don't warn: a green gate on the wrong page is the
      // worst outcome this tool can produce.
      if (vi === 0) {
        const redirect = describeRedirect(url, page.url());
        if (redirect) {
          push([{ kind: "redirected", severity: "fail", viewport: viewport.width, message: redirect }]);
        }
      }

      // A1. Correlated against the wire first: both streams are complete by now (the
      // navigation and `settlePage` above have finished), which is why this cannot be done
      // inside the console handler — Playwright does not guarantee `requestfailed` arrives
      // before the console line describing it.
      push(classifyRuntimeEvents(correlateRuntimeEvents(events, netFailures).events, viewport.width));

      // A3 (+A8 fingerprint on the first viewport — layout-independent)
      const resources = (await page.evaluate(COLLECT_RESOURCES)) as ResourceSample;
      push(judgeResources(resources, viewport.width));
      // Wire-side failures; skip image URLs the DOM probe already
      // attributed to a selector (same basename) to avoid double rows.
      const domImageTails = new Set(resources.brokenImages.map((i) => i.src.split("/").pop()));
      push(
        judgeNetworkFailures(
          netFailures.filter((f) => !(f.resourceType === "image" && domImageTails.has(f.url.split("/").pop()))),
          viewport.width,
        ),
      );
      if (vi === 0) {
        const fp = (await page.evaluate(COLLECT_STYLE_FINGERPRINT)) as StyleFingerprint;
        // link.sheet is non-null even for a 404 (see judgeNetworkFailures) —
        // the wire is authoritative for how many stylesheets actually loaded.
        // Only count failures of the DECLARED link URLs: a failing @import
        // inside a successfully loaded sheet is also wire-typed "stylesheet"
        // and would otherwise zero out loadedStylesheets on a styled page.
        const declaredUrls = new Set(fp.declaredHrefs ?? []);
        const stylesheetFailures = new Set(
          netFailures.filter((f) => f.resourceType === "stylesheet" && declaredUrls.has(f.url)).map((f) => f.url),
        ).size;
        fp.loadedStylesheets = Math.max(0, fp.declaredStylesheets - stylesheetFailures);
        const unstyled = judgeUnstyled(fp, viewport.width);
        if (unstyled) push([unstyled]);
      }

      // A4
      const blocks = (await page.evaluate(COLLECT_INTEGRITY_TEXT)) as IntegrityTextBlock[];
      // The top-level cap applies to every finding class; an explicit
      // per-class collision option still wins.
      const collisions = findTextCollisions(blocks, viewport.width, {
        ...(options.maxFindings !== undefined ? { maxFindings: options.maxFindings } : {}),
        ...(options.collision ?? {}),
      });
      push(collisions.findings);
      exempted.push(...collisions.exempted);

      // A5
      const clipCandidates = (await page.evaluate(COLLECT_CLIP_CANDIDATES)) as ClipCandidate[];
      const clipped = judgeClippedText(clipCandidates, viewport.width, options.maxFindings ?? 12);
      push(clipped.findings);
      exempted.push(...clipped.exempted);

      // A6
      const collapseCandidates = (await page.evaluate(COLLECT_COLLAPSE_CANDIDATES)) as CollapseCandidate[];
      const collapsed = judgeCollapsedContainers(collapseCandidates, viewport.width);
      push(collapsed.findings);
      exempted.push(...collapsed.exempted);

      // A10 — container protrusion
      const protrusionCandidates = (await page.evaluate(COLLECT_PROTRUSIONS)) as ProtrusionCandidate[];
      const protrusions = judgeProtrusions(protrusionCandidates, viewport.width, options.maxFindings ?? 12);
      push(protrusions.findings);
      exempted.push(...protrusions.exempted);

      // A11 — invisible / low-contrast text (solid backgrounds only)
      const { samples } = (await page.evaluate(COLLECT_TEXT_CONTRAST)) as { samples: TextContrastSample[] };
      const measured = textContrastCandidates(samples);
      const contrast = judgeTextContrast(
        measured.candidates,
        measured.skippedComposite,
        viewport.width,
        options.maxFindings ?? 12,
      );
      push(contrast.findings);
      exempted.push(...contrast.exempted);

      // A12 — near-misalignment among siblings sharing an edge
      const alignGroups = (await page.evaluate(COLLECT_ALIGN_GROUPS)) as AlignmentGroup[];
      push(judgeAlignment(alignGroups, viewport.width));

      // A13 — occluded text (paint-order cover by an opaque unrelated element)
      const occlusionCandidates = (await page.evaluate(COLLECT_OCCLUSIONS)) as OcclusionCandidate[];
      const occlusions = findOccludedText(occlusionCandidates, viewport.width);
      push(occlusions.findings);
      exempted.push(...occlusions.exempted);

      // A7 — scan scroll delegation (page-overflow-x is a defect here)
      const scroll = (await page.evaluate(COLLECT_SCROLL_SCRIPT)) as Omit<ScrollScanInput, "source">;
      const scrollReport = analyzeScrollSamples({ source: options.source, ...scroll });
      // The text probe already ruled on these selectors — as findings OR
      // as exemptions (an sr-only span must not resurface as a
      // clipped-content warn from the scroll sweep).
      const clippedSelectors = new Set([
        ...clipped.findings.map((f) => f.selector),
        ...clipped.exempted.map((e) => e.selector),
      ]);
      for (const issue of scrollReport.issues) {
        if (issue.kind === "clipped-content" && issue.selector && clippedSelectors.has(issue.selector)) continue;
        push([
          {
            kind: issue.kind,
            severity: issue.kind === "page-overflow-x" ? "fail" : "warn",
            viewport: viewport.width,
            ...(issue.selector ? { selector: issue.selector } : {}),
            message: issue.message,
          },
        ]);
      }

      // A2 — pixel side, last (after webfont/img settling)
      const shot = PNG.sync.read(await page.screenshot({ fullPage: true }));
      const components = extractComponentsFromRgba(shot.data, shot.width, shot.height);
      // A browser's own screenshot is lossless, so a surface a few levels off the page counts: a
      // white card on #f5f6f8 differs by 10 and read as a near-empty render at the default 12.
      const inkRatio = measureInkRatio(shot.data, shot.width, shot.height, 3);
      const render = judgeRender(
        { componentCount: components.length, inkRatio, textBlocks: blocks.length },
        viewport.width,
      );
      if (render) push([render]);

      stats.push({
        width: viewport.width,
        height: viewport.height,
        components: components.length,
        inkRatio: Number(inkRatio.toFixed(4)),
        textBlocks: blocks.length,
      });
      await page.close();
    }

    if (options.timeline) {
      // "At rest" is the timeline's own rest instant — the page after its motion, with the
      // clock held (`TimelineSweep.rest`) — not the settled sweep above. That sweep runs on the wall clock, so on a
      // page whose motion is script-driven it measures whatever moment it happens to land on:
      // a rAF card sitting over a label at ~1s of load was reported as a resting defect.
      // Exemptions the sweep made still count as ruled on.
      const exemptedKeys = new Set(exempted.map((e) => `${e.kind}|${e.selector ?? ""}|`));
      const collectors = {
        text: COLLECT_INTEGRITY_TEXT,
        clip: COLLECT_CLIP_CANDIDATES,
        collapse: COLLECT_COLLAPSE_CANDIDATES,
        protrusions: COLLECT_PROTRUSIONS,
        contrast: COLLECT_TEXT_CONTRAST,
        occlusions: COLLECT_OCCLUSIONS,
      };
      const transientSeen = new Map<string, IntegrityTimelineRow>();
      const settledRunKeys = new Set(findings.map(integrityFindingKey));
      const retiered = new Set<string>();
      let held = 0;
      // Every width first, then the decisions: a defect at rest at ANY width is a resting
      // defect (the sweep merged it into one finding across widths), so a glimpse of it
      // mid-motion at another width must not take that finding apart.
      const perViewport: { rows: ReturnType<typeof tierByPersistence<IntegrityFinding>> }[] = [];
      const restingAnywhere = new Set<string>(exemptedKeys);
      for (const viewport of viewports) {
        const { samples, rest, frames } = await sampleIntegrityTimeline(
          browser,
          url,
          viewport,
          {
            ...(options.timeline.at ? { at: options.timeline.at } : {}),
            ...(options.timeline.frames ? { frames: options.timeline.frames } : {}),
            ...(options.storageState ? { storageState: options.storageState } : {}),
            ...(options.reducedMotion ? { reducedMotion: true } : {}),
            ...(options.colorScheme ? { colorScheme: options.colorScheme } : {}),
            ...(options.har ? { har: options.har } : {}),
            ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
            ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}),
            ...(options.maxFindings !== undefined ? { maxFindings: options.maxFindings } : {}),
          },
          collectors,
        );
        timelineInstants.push({ viewport: viewport.width, atMs: samples.map((sample) => sample.atMs) });
        if (frames) {
          const { dir, manifest, count, unstable } = frames;
          timelineFrames.push({ viewport: viewport.width, dir, manifest, count, unstable });
        }
        const keyed = samples.map((sample) => ({
          atMs: sample.atMs,
          findings: sample.findings.map((f) => ({ key: integrityFindingKey(f), finding: f })),
        }));
        const finalKeys = new Set(rest.findings.map(integrityFindingKey));
        for (const key of finalKeys) restingAnywhere.add(key);
        perViewport.push({ rows: tierByPersistence(keyed, finalKeys) });
      }
      for (const { rows } of perViewport) {
        for (const row of rows) {
          if (restingAnywhere.has(row.key)) continue;
          const timeline = { seenAtMs: row.seenAtMs, run: row.run };
          // The settled sweep reported this, but with the clock held it is gone once the
          // motion ends: the sweep caught the page mid-motion. Re-tiered like any other.
          const caughtMidMotion = settledRunKeys.has(row.key);
          if (caughtMidMotion && !retiered.has(row.key)) {
            retiered.add(row.key);
            const index = findings.findIndex((f) => integrityFindingKey(f) === row.key);
            if (index >= 0) findings.splice(index, 1);
            seen.delete(row.key);
          }
          const note = caughtMidMotion ? "; the settled run measured it mid-motion" : "";
          if (row.tier === "held") {
            const before = findings.length;
            push([
              {
                ...row.finding,
                message: `While the page moves (held ${formatInstant(row.run.fromMs)}-${formatInstant(row.run.toMs)}ms of page time, ${row.run.samples} instants; absent once it stops${note}): ${row.finding.message}`,
                evidence: { ...(row.finding.evidence ?? {}), timeline },
              },
            ]);
            if (findings.length > before) held++;
          } else if (!transientSeen.has(row.key)) {
            transientSeen.set(row.key, { finding: row.finding, ...timeline });
          }
        }
      }
      // A defect held at one width and a glimpse at another is held.
      const heldKeys = new Set(findings.map(integrityFindingKey));
      timelineTransient.push(...[...transientSeen].filter(([key]) => !heldKeys.has(key)).map(([, row]) => row));
      timelineHeld = held;
    }
  });

  // User exemptions apply BEFORE the verdict, and every exempted finding is
  // moved into `exempted` rather than dropped — the suppression stays visible in
  // the report and in --json.
  // Transient timeline rows go through the same exemptions, in the same call, so a rule that
  // only matched a glimpse is not reported as unused.
  const transientFindings = new Set(timelineTransient.map((row) => row.finding));
  const allowed = applyAllowRules([...findings, ...transientFindings], options.allow ?? []);
  findings.length = 0;
  findings.push(...allowed.findings.filter((f) => !transientFindings.has(f)));
  exempted.push(...allowed.exempted);
  const keptTransient = new Set(allowed.findings.filter((f) => transientFindings.has(f)));

  const order: Record<"fail" | "warn", number> = { fail: 0, warn: 1 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.viewport - b.viewport);
  const kickback = findings.map(
    (f) =>
      `[${f.kind}]${f.selector ? ` ${f.selector}` : ""} (viewport ${
        f.viewports && f.viewports.length > 1 ? f.viewports.join(",") : f.viewport
      }): ${f.message}`,
  );
  const verdict = findings.some((f) => f.severity === "fail") ? "defects" : "clean";
  // No ledger append here. `integrityGate.ledger` writes the row, so the
  // runner owns it — which is what makes `--json`-only callers, the MCP
  // server, and `verify markup`'s folded-in gates all record once and obey
  // VLMKIT_NO_LEDGER. This function appended a second `integrity-check` row
  // on top of the gate's `check-integrity` one, double-counting run history.
  return {
    source: options.source,
    verdict,
    ...(options.colorScheme ? { colorScheme: options.colorScheme } : {}),
    findings,
    exempted,
    viewports: stats,
    kickback,
    ...(allowed.unusedRules.length > 0 ? { unusedAllowRules: allowed.unusedRules } : {}),
    ...(options.timeline
      ? {
          timeline: {
            instants: timelineInstants,
            held: timelineHeld,
            transient: timelineTransient.filter((row) => keptTransient.has(row.finding)),
            ...(timelineFrames.length > 0 ? { frames: timelineFrames } : {}),
          },
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// CLI

export function formatIntegrityReport(report: IntegrityReport, rules?: RuleView): string {
  const lines: string[] = [];
  lines.push(`${BOLD}${CYAN}vlmkit check integrity${RESET}`);
  lines.push(`${DIM}source: ${report.source}${RESET}`);
  if (report.colorScheme)
    lines.push(`${DIM}color scheme: ${report.colorScheme} (prefers-color-scheme emulated)${RESET}`);
  lines.push("");
  // Honour the project's rule settings in the PROSE, not only in the exit code.
  // `--rule low-contrast-text=off` used to print `3 finding(s) suppressed by rule
  // settings` and then print all three anyway, and count them on the verdict line —
  // because the prose renders from this report while suppression happens on the
  // runner's normalized finding list. v6's adopting agent hit the re-tuning half:
  // "the noise I re-tuned away is still in every CI log."
  //
  // `severityFor` maps a finding kind to what the settings made of it. A gate finding
  // kind IS the rule id here, which is what makes this a lookup rather than a guess.
  const severityFor = (kind: string, emitted: "fail" | "warn"): "fail" | "warn" | "info" | "off" => {
    // `setting`, NOT `effective`. `effective` falls back to the gate's rule TABLE, and this
    // gate deliberately emits some kinds at either severity depending on evidence —
    // `js-error` is a fail during construction and a warn after load, and `text-clipped` and
    // `degenerate-render` do the same. The runner keeps the emitted severity unless a setting
    // says otherwise ("only an explicit setting re-tunes"), so reading the table here printed
    // this, two adjacent lines, on a page that throws after load:
    //
    //     verdict: DEFECTS (1 fail, 0 warn, 0 exempted)
    //       exits 0 — 1 warn(s) did not fail this command.
    //
    // The rule-aware prose this function exists for was fixing the suppression half of the
    // contradiction while introducing an upgrade half.
    const setting = rules?.setting(kind);
    if (!setting) return emitted;
    const effective = setting;
    if (effective === "off") return "off";
    // The runner's vocabulary is suspect/warn/info; this gate's is fail/warn. `suspect`
    // is this gate's `fail`. `info` gets its own tier rather than collapsing into
    // `warn`: a rule demoted to informational is still worth printing, and printing it
    // as a warning is exactly the "I re-tuned it and nothing changed" the demotion was
    // meant to answer.
    if (effective === "suspect") return "fail";
    if (effective === "info") return "info";
    return "warn";
  };
  const shown = report.findings
    .map((f) => ({ finding: f, severity: severityFor(f.kind, f.severity) }))
    .filter((f) => f.severity !== "off");
  const fails = shown.filter((f) => f.severity === "fail").length;
  const warns = shown.filter((f) => f.severity === "warn").length;
  const infos = shown.length - fails - warns;
  // Three words, not two. `CLEAN` used to print whenever nothing FAILED, so a run
  // with warns read as `CLEAN (0 fail, 3 warn, 0 exempted)` — a verdict contradicting
  // its own counts, which v5's repair agent called "a coin-flip in CI" about the
  // equivalent line on `check design`. Widening the contrast floor made it common
  // rather than rare, so it is fixed here rather than recorded.
  //
  // `report.verdict` keeps its two values: it is the JSON contract, and it means
  // exactly "did anything fail". Only the printed word gains the middle case.
  const word =
    fails > 0
      ? `${RED}DEFECTS${RESET}`
      : warns > 0
        ? `${YELLOW}NO DEFECTS, ${warns} WARN${RESET}`
        : `${GREEN}CLEAN${RESET}`;
  // The exit code is NOT appended here. The runner inserts it directly under this line
  // for every gate (`withExitIntent`), so stating it here too would print it twice —
  // and one gate saying it while twenty-six do not is the divergence that put the
  // `--wait-until` hint on two gates out of four.
  lines.push(
    `verdict: ${word} (${fails} fail, ${warns} warn` +
      (infos > 0 ? `, ${infos} info` : "") +
      `, ${report.exempted.length} exempted)`,
  );
  for (const v of report.viewports) {
    lines.push(
      `${DIM}  ${v.width}x${v.height}: ${v.components} component(s), ink ${(v.inkRatio * 100).toFixed(1)}%, ${v.textBlocks} text block(s)${RESET}`,
    );
  }
  if (shown.length > 0) {
    lines.push("");
    lines.push("Findings:");
    for (const { finding: f, severity } of shown) {
      const icon =
        severity === "fail" ? `${RED}x${RESET}` : severity === "info" ? `${DIM}i${RESET}` : `${YELLOW}!${RESET}`;
      // Show every width it appeared at: "@1280" and "@1280,768,375" are
      // different bugs to fix, and the caller cannot tell them apart otherwise.
      const at = f.viewports && f.viewports.length > 1 ? f.viewports.join(",") : String(f.viewport);
      lines.push(`  ${icon} [${f.kind}]${f.selector ? ` ${f.selector}` : ""} @${at}: ${f.message}`);
    }
  } else {
    lines.push("");
    lines.push(`${GREEN}No integrity defects detected.${RESET}`);
  }
  // Image mode evaluates 6 of 18 rules (8 with paint). A bare "No integrity defects detected." would let
  // that read as full coverage, which is the one way this feature could do harm: the value
  // of a gate is what a clean result rules out, and a clean result over a third of the
  // rules rules out a third as much. Printed next to the verdict, not in a footnote.
  const coverage = report as Partial<{
    skippedRules: { rule: string; reason: string }[];
    inertRules: { rule: string; reason: string }[];
  }>;
  if (coverage.skippedRules && coverage.skippedRules.length > 0) {
    lines.push("");
    lines.push(
      `${YELLOW}Coverage: image mode — ${coverage.skippedRules.length} rule(s) cannot be` +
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
  }
  if (report.exempted.length > 0) {
    const user = report.exempted.filter((e) => e.reason.startsWith("user exemption"));
    const tool = report.exempted.filter((e) => !e.reason.startsWith("user exemption"));
    // Split by who decided. A reviewer auditing a tool exemption is checking the
    // rule; auditing a user exemption is checking a colleague's judgement call,
    // and conflating the two hides which is which.
    for (const [label, rows] of [
      ["Exempted candidates (the tool's call — audit the rule, not the page)", tool],
      ["Exempted by --allow (your call — the finding was real and accepted)", user],
    ] as const) {
      if (rows.length === 0) continue;
      lines.push("");
      lines.push(`${label}:`);
      for (const e of rows.slice(0, 15)) {
        lines.push(`  ${DIM}- [${e.kind}] ${e.selector ?? ""} @${e.viewport}: ${e.reason}${RESET}`);
      }
      if (rows.length > 15) lines.push(`  ${DIM}… ${rows.length - 15} more${RESET}`);
    }
  }
  if (report.timeline) {
    const t = report.timeline;
    lines.push("");
    // The instants are the reading instruction: "held" means held across consecutive ones, so
    // a reader needs to know how far apart they were.
    lines.push(
      `Timeline: ${t.instants.map((i) => `${i.viewport}px at ${i.atMs.map(formatInstant).join("/")}ms`).join("; ")}` +
        ` (page time, clock and animations held) — ${t.held} held finding(s) above, ${t.transient.length} transient`,
    );
    for (const row of t.transient.slice(0, 10)) {
      const f = row.finding;
      lines.push(
        `  ${DIM}- [${f.kind}]${f.selector ? ` ${f.selector}` : ""} @${f.viewport}, only at ${row.seenAtMs.map(formatInstant).join("/")}ms: ${f.message}${RESET}`,
      );
    }
    if (t.transient.length > 10) lines.push(`  ${DIM}… ${t.transient.length - 10} more transient${RESET}`);
    if (t.transient.length > 0) {
      lines.push(
        `${DIM}  Transient = seen at no two consecutive instants: a glimpse mid-motion, reported without weight.${RESET}`,
      );
    }
    for (const f of t.frames ?? []) {
      lines.push(
        `Frames (${f.viewport}px): ${f.count} written to ${f.dir}, manifest ${f.manifest}` +
          (f.unstable > 0
            ? ` — ${YELLOW}${f.unstable} never captured the same twice (motion nothing holds)${RESET}`
            : ""),
      );
    }
  }
  if (report.unusedAllowRules && report.unusedAllowRules.length > 0) {
    lines.push("");
    lines.push(`${YELLOW}${report.unusedAllowRules.length} --allow rule(s) matched nothing${RESET}`);
    for (const r of report.unusedAllowRules) {
      lines.push(`  ${DIM}- ${r.raw}${RESET}`);
    }
    lines.push(`${DIM}Delete them: an exemption kept past the pattern it covered only widens the blind spot.${RESET}`);
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check integrity` is declared in `../gates/integrity.gate.ts` and driven by the core
 * runner (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument
 * parsing, `--json`, `--advisory`, the run ledger and the exit code.
 */
