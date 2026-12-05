#!/usr/bin/env node
/**
 * Verified scripted browser flow (key-free half of the "verified
 * agent"; docs/design/mcp-and-agent-expansion.md Part B).
 *
 * A flow is a list of steps: each step performs a browser action and
 * then asserts a deterministic post-condition on the live DOM. The run
 * FAILS the first time a post-condition is unmet — the difference from
 * every LLM-per-step browser agent is that "it did something" is not
 * success; "the asserted state actually holds" is. No LLM: the flow is
 * given (a planner may emit it later, but the verification engine is
 * fully deterministic).
 *
 * Assertion vocabulary (post-condition language):
 *   - attr    : an attribute of `selector` equals a value (aria-expanded=true)
 *   - visible : `selector` is displayed with non-zero box
 *   - hidden  : `selector` is absent or not displayed
 *   - focused : `selector` holds (or contains) document.activeElement
 *   - text    : `selector`'s textContent contains a substring
 *   - count   : number of `selector` matches equals a value
 *
 * CLI:
 *   vlmkit verify flow <html-or-url> --flow <flow.json> [--json]
 */
import type { Page } from "playwright";
import { withAuthState } from "@mizchi/vlmkit-core/auth-state.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { type PageLoadOptions, applyHar, navigationOptions } from "@mizchi/vlmkit-core/page-load.ts";
import { settlePage, sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";
import { appendRunLedger } from "@mizchi/vlmkit-core/run-ledger.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { ruleTier } from "@mizchi/vlmkit-core/plugin/rule-tier.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";

import {
  DEFAULT_FLOW_VIEWPORT,
  FLOW_SCROLL_SCRIPT,
  FLOW_STEP_INSPECTION_SCRIPT,
  runFlowSteps,
  summarizeFlow,
  validateFlow,
  type Flow,
  type FlowDriver,
  type FlowVerifyReport,
  type StepResult,
} from "./flow-steps.ts";
import { playwrightKeyboardDriver } from "./keyboard-driver.ts";
export { FLOW_ACTIONS, FLOW_ASSERTS, validateFlow } from "./flow-steps.ts";
export type { Flow, FlowAction, FlowAssert, FlowStep, FlowVerifyReport, StepResult } from "./flow-steps.ts";

async function runAction(page: Page, a: Parameters<FlowDriver["act"]>[0]): Promise<void> {
  switch (a.action) {
    case "click":
      await page.click(a.selector, { timeout: 5000, ...(a.force ? { force: true } : {}) });
      return;
    case "fill":
      await page.fill(a.selector, a.value, { timeout: 5000 });
      return;
    case "type":
      await page.type(a.selector, a.text, { timeout: 5000 });
      return;
    case "focus":
      await page.focus(a.selector, { timeout: 5000 });
      return;
    case "hover":
      await page.hover(a.selector, { timeout: 5000 });
      return;
    case "scroll":
      if (a.selector !== undefined) await page.waitForSelector(a.selector, { state: "attached", timeout: 5000 });
      if (!(await page.evaluate(`(${FLOW_SCROLL_SCRIPT})(${JSON.stringify(a)})`))) {
        throw new Error(`Could not find scroll target ${a.selector}`);
      }
      return;
    case "wait":
      await page.waitForTimeout(a.ms);
      return;
  }
}

export interface FlowVerifyOptions extends PageLoadOptions {
  /**
   * Playwright storage-state file so gates can measure pages behind a
   * login. Falls back to VLMKIT_STORAGE_STATE. See auth-state.ts.
   */
  storageState?: string;
  source: string;
  flow: Flow;
}

export async function runFlowVerify(options: FlowVerifyOptions): Promise<FlowVerifyReport> {
  validateFlow(options.flow);
  let steps: StepResult[] = [];
  let redirected: string | undefined;
  await withBrowser(async (browser) => {
    const page = await browser.newPage(
      withAuthState({ viewport: options.flow.viewport ?? DEFAULT_FLOW_VIEWPORT }, options.storageState),
    );
    const url = sourceToUrl(options.source);
    await applyHar(page, options.har);
    // `load` stays this gate's default milestone — the settle below already
    // bounds a network-idle wait, which is why a flow survives a page that
    // never reaches idle. `--wait-until` can still lower it.
    await page.goto(url, navigationOptions(options, "load"));
    // Assertions read the DOM through `page.evaluate`, which — unlike a
    // Playwright action — does not auto-wait. Without this settle a flow
    // pointed at a client-rendered view asserts against the placeholder:
    // measured 2026-08-02, `count .card expected 2, measured 0` on a page where
    // `check layout` measured 2 at the same instant. The failure read as a
    // markup defect, and the only workaround was for the flow author to guess
    // at an explicit `{"action":"wait"}` first step.
    await settlePage(page);
    redirected = /^https?:\/\//.test(options.source)
      ? (describeRedirect(options.source, page.url()) ?? undefined)
      : undefined;

    steps = await runFlowSteps(options.flow, {
      ...playwrightKeyboardDriver(page),
      act: (action) => runAction(page, action),
      inspect: (step) => page.evaluate(`(${FLOW_STEP_INSPECTION_SCRIPT})(${JSON.stringify(step)})`),
      screenshot: async () => (await page.screenshot({ timeout: 5000 })).toString("base64"),
    });
  });
  const report = summarizeFlow(options.source, options.flow, steps, redirected);
  appendRunLedger({
    tool: "verify-flow",
    source: options.source,
    headline: {
      done: report.done,
      passed: report.passed,
      total: report.total,
      ...(redirected ? { redirected: true } : {}),
    },
  });
  return report;
}

export function formatFlowReport(report: FlowVerifyReport, rules?: RuleView): string {
  const lines: string[] = [];
  const off = (rule: string) => ruleTier(rules, rule, "suspect") === "off";
  const stepFailedOff = off("step-failed");
  lines.push(`${BOLD}${CYAN}vlmkit verify flow${RESET}`);
  lines.push(`${DIM}source: ${report.source}${RESET}`);
  if (report.viewport) lines.push(`${DIM}viewport: ${report.viewport.width}x${report.viewport.height}${RESET}`);
  if (report.redirected && !off("redirected")) {
    lines.push(`${RED}x ${report.redirected}${RESET}`);
    lines.push(`${DIM}  Every step below ran against that page.${RESET}`);
  } else if (report.redirected) {
    lines.push(`${DIM}- ${report.redirected} — NOT reported (redirected off)${RESET}`);
  }
  lines.push("");
  // `passed/total` are the measurement and stay; the word is what the settings leave of it.
  const failedLive = !stepFailedOff && report.steps.some((s) => !s.passed);
  const redirectLive = report.redirected !== undefined && !off("redirected");
  const done = report.done || !(failedLive || redirectLive);
  lines.push(
    `verdict: ${done ? `${GREEN}DONE${RESET}` : `${RED}FAILED${RESET}`} (${report.passed}/${report.total} steps)` +
      (done && !report.done
        ? ` ${DIM}(step-failed off — the failing steps below are measured, not reported)${RESET}`
        : ""),
  );
  lines.push("");
  for (const s of report.steps) {
    const mark = s.passed ? `${GREEN}✓${RESET}` : stepFailedOff ? `${DIM}-${RESET}` : `${RED}✗${RESET}`;
    lines.push(`${mark} step ${s.index + 1}: ${s.label}`);
    if (s.actionError) lines.push(`    ${RED}action failed:${RESET} ${s.actionError}`);
    if (s.observationError) lines.push(`    ${RED}observation failed:${RESET} ${s.observationError}`);
    for (const a of s.assertions) {
      const m = a.passed ? `${GREEN}✓${RESET}` : `${RED}✗${RESET}`;
      const spec = a.assert;
      const want =
        spec.assert === "scroll"
          ? `scroll top=${spec.top}${spec.left === undefined ? "" : `, left=${spec.left}`}`
          : spec.assert === "value"
            ? `value=${JSON.stringify(spec.equals)}`
            : spec.assert === "attr"
              ? `${spec.name}=${spec.equals}`
              : spec.assert === "text"
                ? `text~"${spec.contains}"`
                : spec.assert === "count"
                  ? `count=${spec.equals}`
                  : spec.assert;
      lines.push(
        `    ${m} ${"selector" in spec ? spec.selector : ""} ${want} ${a.passed ? "" : `${RED}(got: ${a.actual})${RESET}`}`,
      );
    }
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `verify flow` is declared in `../gates/verify.gate.ts` and driven by the core runner
 * (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument parsing,
 * `--json`, `--advisory`, the run ledger and the exit code.
 */
