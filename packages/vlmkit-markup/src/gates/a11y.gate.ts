/**
 * The three `check a11y *` gates: contrast, touch, focus.
 *
 * They share a shape (render once, sample, write a markdown report, list the
 * failures) and a set of flags, so they live in one file. Each is still an
 * independent gate with its own id, rule table and command.
 *
 * These are the first three-token commands in the registry
 * (`["check", "a11y", "contrast"]`). The registry resolves longest-prefix, so
 * no dispatcher special-casing is needed — the hand-written `CHECK_A11Y`
 * branch in `src/cli/cli.ts` goes away.
 *
 * Severity: `suspect`, for all three. These findings are violations of an
 * external standard (WCAG), not of a preference the caller declared — the
 * distinction that keeps `check tokens` and `check theme` at `warn`. Note that
 * `check a11y touch` and `check a11y focus` previously had no exit logic at
 * all, so this is a real behavior change: they now fail on a finding, and
 * `--advisory` is the opt-out.
 */

import { join } from "node:path";
import { readAll, readChoice, readFlag } from "@mizchi/vlmkit-core/arg-reader.ts";
import { parseSelectorAllowRules, selectorAllowHelp } from "../inspect/selector-exemption.ts";
import {
  COLOR_SCHEME_INPUT,
  PAGE_LOAD_INPUTS,
  parseColorScheme,
  parsePageLoad,
} from "@mizchi/vlmkit-core/page-load.ts";
import { defineGate } from "@mizchi/vlmkit-core/plugin/contract.ts";
import type { Finding } from "@mizchi/vlmkit-core/plugin/contract.ts";
import {
  type A11yContrastOptions,
  type A11yContrastReport,
  formatA11yContrastReport,
  runA11yContrast,
} from "../a11y-contrast.ts";
import {
  type TouchCheckOptions,
  type TouchReport,
  type WcagTouchLevel,
  formatA11yTouchReport,
  runA11yTouch,
} from "../a11y-touch.ts";
import {
  type FocusOrderOptions,
  type FocusOrderReport,
  formatFocusOrderReport,
  runFocusOrder,
} from "../a11y-focus-order.ts";
import { focusFindingSeverity } from "../a11y-focus-order-measurement.ts";
import { firstPositional, optionalInt, runOutputDir, viewportFlag } from "@mizchi/vlmkit-core/plugin/args.ts";

const A11Y_VALUE_FLAGS = ["--output-dir", "--report", "--level", "--max-steps", "--viewport", "--allow"];

/**
 * Flags every a11y gate shares. `quiet` is forced: the runner owns output.
 *
 * The default directory is keyed on the source, not one folder per gate. Measured on
 * two pages in a row: both wrote `report.md` and `page.png` into
 * `test-results/a11y-contrast/`, so the second silently replaced the first - the same
 * clobber v2 found in `check drift component` and that was fixed for drift alone.
 */
function reportFlags(argv: readonly string[], defaultDir: string, source: string) {
  const outputDir = readFlag(argv, "output-dir");
  const reportPath = readFlag(argv, "report");
  return {
    outputDir: outputDir ?? runOutputDir(defaultDir, source),
    quiet: true,
    ...(reportPath ? { reportPath } : {}),
  };
}

const REPORT_INPUTS = (defaultDir: string) => [
  {
    name: "output-dir",
    placeholder: "dir",
    kind: "path" as const,
    description: "Screenshot / report output directory",
    defaultDescription: `./test-results/${defaultDir}`,
  },
  { name: "report", placeholder: "path", kind: "path" as const, description: "Markdown report path" },
];

export const a11yContrastGate = defineGate<A11yContrastReport, A11yContrastOptions>({
  id: "check.a11y.contrast",
  command: ["check", "a11y", "contrast"],
  title: "WCAG AA contrast scan",
  summary: "WCAG AA contrast scan",
  category: "correctness",
  usage: `Measures the computed contrast ratio of every text-bearing element
against its effective background and reports each pair below the WCAG AA
threshold for its font size and weight.`,
  rules: [
    {
      id: "contrast-below-aa",
      title: "Text contrast below the WCAG AA threshold for its size/weight",
      severity: "suspect",
      docs: "The report gives the measured ratio, the required ratio, and both hex values.",
    },
  ],
  inputs: [
    {
      name: "source",
      placeholder: "html-or-url",
      kind: "path-or-url",
      description: "Page to scan",
      positional: 0,
      required: true,
    },
    {
      name: "allow",
      placeholder: "<selector>;<reason>",
      kind: "string",
      repeatable: true,
      description: selectorAllowHelp({
        ruleId: "contrast-below-aa",
        example: "p.hint;brand grey signed off pending the palette refresh",
        extra:
          "`check integrity` reports the same colours as a warn and has had a per-selector" +
          " exemption for a while; this gate reports them as a fail, so without one an" +
          " approved brand grey forced the whole rule off.",
      }),
    },
    ...REPORT_INPUTS("a11y-contrast"),
    COLOR_SCHEME_INPUT,
    ...PAGE_LOAD_INPUTS,
  ],
  parse: (argv) => {
    const htmlPath = firstPositional(argv, "vlmkit check a11y contrast <html-or-url>", A11Y_VALUE_FLAGS);
    const allow = readAll(argv, "allow");
    parseSelectorAllowRules(allow, { ruleId: "contrast-below-aa" });
    return {
      htmlPath,
      ...(allow.length > 0 ? { allow } : {}),
      ...reportFlags(argv, "a11y-contrast", htmlPath),
      ...parsePageLoad(argv),
      ...parseColorScheme(argv),
    };
  },
  run: (options) => runA11yContrast(options),
  findings: (report): Finding[] =>
    report.failures.map((f) => ({
      rule: "contrast-below-aa",
      severity: "suspect",
      message: `${f.ratio.toFixed(2)}:1 (need ${f.requiredAA}) — ${f.foreground.hex} on ${f.background.hex} — "${f.text}"`,
      evidence: { path: f.path, tag: f.tag, ratio: f.ratio, required: f.requiredAA, bbox: f.bbox },
    })),
  format: formatA11yContrastReport,
  ledger: (report, options) => ({
    tool: "check-a11y-contrast",
    source: options.htmlPath,
    headline: { inspected: report.totalText, failures: report.failures.length, report: report.reportPath },
  }),
});

export const a11yTouchGate = defineGate<TouchReport, TouchCheckOptions>({
  id: "check.a11y.touch",
  command: ["check", "a11y", "touch"],
  title: "Touch-target size check",
  summary: "Touch-target size check",
  category: "correctness",
  usage: `Measures every interactive element's rendered box and reports targets whose
SHORTER SIDE is under the level's floor: 24px at AA (default, WCAG 2.5.8),
44px at AAA (WCAG 2.5.5). A target at or above the floor is never reported,
whatever its spacing.

AA is the default because it is the level conformance is defined against, W3C
advises against requiring AAA as a general policy, and \`vlmkit diff-pr\` was
already running this check at AA — so the CLI and CI could disagree about one
page. --level AAA is one flag away and reports far more: 2.5.5 has no spacing
exception, so on a Bootstrap or vite.dev page nearly every target fails it.

Two of each criterion's own exceptions are applied, because they are decidable
from the page:

  inline   The target is in a sentence — computed \`display: inline\` with text
           beside it in the same block — so the line-height sizes it and the
           author cannot grow it without breaking the prose. Both levels.
  spacing  A 24px circle centered on the target intersects neither another
           target's box nor another undersized target's circle. AA only: 2.5.5
           has no spacing exception, so --level AAA still reports these.

Excused targets are LISTED, not dropped — the report has its own section for
them, so you can disagree with the call. The criterion's other three exceptions
(Equivalent, User-agent control, Essential) need intent rather than
measurement: declare those with --allow "<selector>;<reason>", which also
scopes out a vendor widget's controls.

\`clustered\` on a finding means another below-floor target sits within 24px
center-to-center. It ANNOTATES; it never causes a finding, and it no longer
suppresses one either — the spacing exception above is what acts on adjacency.

If the level's floor is right but a failing build is not,
--rule target-undersized=warn keeps the findings without failing.`,
  rules: [
    {
      id: "target-undersized",
      title: "Interactive target smaller than the WCAG minimum",
      severity: "suspect",
      docs: "Switch the threshold with --level AA (24px) instead of disabling the rule.",
    },
  ],
  inputs: [
    {
      name: "source",
      placeholder: "html-or-url",
      kind: "path-or-url",
      description: "Page to scan",
      positional: 0,
      required: true,
    },
    {
      name: "level",
      kind: "string",
      description: "Shorter-side floor — AA is 24px (WCAG 2.5.8), AAA is 44px (2.5.5)",
      choices: ["AAA", "AA"],
      defaultDescription: "AA",
    },
    {
      name: "allow",
      placeholder: "<selector>;<reason>",
      kind: "string",
      repeatable: true,
      description: selectorAllowHelp({
        ruleId: "target-undersized",
        example: "button.vendor-zoom-in;MapLibre's own control, sized by the library",
        extra:
          "Use it for a vendor widget's controls, which are a page-level fact this gate" +
          " cannot infer. Turning the rule off page-wide would also stop checking your own.",
      }),
    },
    ...REPORT_INPUTS("a11y-touch"),
    ...PAGE_LOAD_INPUTS,
  ],
  parse: (argv) => {
    const source = firstPositional(argv, "vlmkit check a11y touch <html-or-url>", A11Y_VALUE_FLAGS);
    const allow = readAll(argv, "allow");
    // Parsed before the browser starts, so a typo'd exemption fails in milliseconds.
    parseSelectorAllowRules(allow, { ruleId: "target-undersized" });
    return {
      source,
      level: (readChoice(argv, "level", ["AAA", "AA"] as const) ?? "AA") as WcagTouchLevel,
      ...(allow.length > 0 ? { allow } : {}),
      ...reportFlags(argv, "a11y-touch", source),
      ...parsePageLoad(argv),
    };
  },
  run: (options) => runA11yTouch(options),
  findings: (report): Finding[] =>
    report.failures.map((f) => ({
      rule: "target-undersized",
      severity: "suspect",
      message:
        `${Math.round(f.bbox.width)}x${Math.round(f.bbox.height)}` +
        ` (min side ${Math.round(f.minSide)}, need ${f.required})${f.cluster ? ", clustered" : ""}` +
        ` — "${f.text}"`,
      evidence: { path: f.path, tag: f.tag, minSide: f.minSide, required: f.required, cluster: f.cluster },
    })),
  format: formatA11yTouchReport,
  ledger: (report, options) => ({
    tool: "check-a11y-touch",
    source: options.source,
    headline: {
      level: report.level,
      inspected: report.inspectedCount,
      failures: report.failures.length,
      // On the ledger because it moves the failure count: a run reporting 0 failures
      // over 18 targets reads very differently once you know 7 of them are undersized
      // and excused. Without it, comparing two runs across a level change looks like
      // the page got better.
      wcagExempt: report.wcagExempt?.length ?? 0,
      report: report.reportPath,
    },
  }),
});

export const a11yFocusGate = defineGate<FocusOrderReport, FocusOrderOptions>({
  id: "check.a11y.focus",
  command: ["check", "a11y", "focus"],
  title: "Focus order / trap check",
  summary: "Focus order / trap check",
  category: "correctness",
  usage: `Walks Tab focus through the page and compares the visual position of
each stop against the previous one: focus that returns to the same element,
moves backward, or jumps several visual rows at a time is reported.`,
  rules: [
    {
      id: "trap",
      title: "Focus stays on the same element across a Tab press",
      severity: "suspect",
      docs: "A keyboard user cannot get past it. The most serious of the three.",
    },
    { id: "reverse", title: "Focus moved backward against reading order", severity: "suspect" },
    { id: "skip-row", title: "Focus skipped more than one visual row", severity: "warn" },
  ],
  inputs: [
    {
      name: "source",
      placeholder: "html-or-url",
      kind: "path-or-url",
      description: "Page to walk",
      positional: 0,
      required: true,
    },
    {
      name: "max-steps",
      placeholder: "n",
      kind: "number",
      description: "Maximum Tab presses",
      defaultDescription: "64",
    },
    // Focus order is judged from each stop's x/y, so the width is part of the
    // question. A dogfood agent: "`check a11y focus` has no `--viewport` flag while
    // `check animation` does — focus order is only checkable at one unnamed width,
    // even though the wrapped toolbar changes visual order at 375px."
    { name: "viewport", placeholder: "WxH", kind: "string", description: "Viewport", defaultDescription: "1280x720" },
    ...REPORT_INPUTS("a11y-focus-order"),
    ...PAGE_LOAD_INPUTS,
  ],
  parse: (argv) => {
    const maxSteps = optionalInt(argv, "max-steps", { min: 1 });
    const viewport = viewportFlag(argv);
    const source = firstPositional(argv, "vlmkit check a11y focus <html-or-url>", A11Y_VALUE_FLAGS);
    return {
      source,
      ...(maxSteps !== undefined ? { maxSteps } : {}),
      ...(viewport ? { viewport } : {}),
      ...reportFlags(argv, "a11y-focus-order", source),
      ...parsePageLoad(argv),
    };
  },
  run: (options) => runFocusOrder(options),
  findings: (report): Finding[] =>
    report.findings.map((f) => ({
      rule: f.kind,
      // A skipped row is a layout smell rather than a blocked keyboard path,
      // so it stays a warn while trap and reverse fail the command.
      severity: focusFindingSeverity(f),
      message: f.message,
      evidence: { fromIndex: f.fromIndex, toIndex: f.toIndex },
    })),
  format: formatFocusOrderReport,
  ledger: (report, options) => ({
    tool: "check-a11y-focus",
    source: options.source,
    headline: { steps: report.steps.length, findings: report.findings.length, report: report.reportPath },
  }),
});
