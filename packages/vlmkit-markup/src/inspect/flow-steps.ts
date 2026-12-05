import { UsageError } from "@mizchi/vlmkit-core/cli-error.ts";
import { STABLE_SELECTOR_JS } from "@mizchi/vlmkit-core/stable-selector.ts";
import type { KeyboardDriver } from "./keyboard-driver.ts";

export type FlowAction =
  /**
   * `force` skips Playwright's actionability wait. Needed to assert that a
   * genuinely disabled control DOES NOTHING when clicked: Playwright refuses
   * to click `aria-disabled="true"` elements, so without force the honest
   * implementation times out — and the S19 run showed an agent "fixing"
   * that by making aria-disabled transient (set for 50ms, then removed),
   * which passes the assert while lying to assistive tech. Force lets the
   * flow author click through the disabled state instead.
   */
  | { action: "click"; selector: string; force?: boolean }
  | { action: "press"; selector?: string; key: string }
  | { action: "fill"; selector: string; value: string }
  | { action: "type"; selector: string; text: string }
  | { action: "focus"; selector: string }
  | { action: "hover"; selector: string }
  | { action: "scroll"; selector?: string; top: number; left?: number }
  | { action: "wait"; ms: number };

export type FlowAssert =
  | { assert: "attr"; selector: string; name: string; equals: string | null }
  | { assert: "visible"; selector: string }
  | { assert: "hidden"; selector: string }
  | { assert: "focused"; selector: string }
  | { assert: "text"; selector: string; contains: string }
  | { assert: "value"; selector: string; equals: string }
  | { assert: "scroll"; selector?: string; top: number; left?: number }
  | { assert: "count"; selector: string; equals: number };

export interface FlowStep {
  /** Optional human label for the step. */
  label?: string;
  do: FlowAction;
  /** Post-conditions checked after the action; all must hold. */
  expect?: FlowAssert[];
  /** Evidence captured after the action in the same page. */
  observe?: { boxes?: string[]; screenshot?: boolean };
}

export interface FlowViewport {
  width: number;
  height: number;
}

export interface Flow {
  viewport?: FlowViewport;
  steps: FlowStep[];
}

export const DEFAULT_FLOW_VIEWPORT = { width: 1280, height: 800 } as const;

export interface StepResult {
  index: number;
  label: string;
  action: string;
  actionError?: string;
  observationError?: string;
  assertions: { assert: FlowAssert; passed: boolean; actual: string }[];
  focused?: string | null;
  /** First match for each selector, in viewport-relative CSS pixels. */
  boxes?: { selector: string; rect: { x: number; y: number; width: number; height: number } | null }[];
  /** Base64 PNG; MCP adapters put this in image content. */
  screenshot?: string;
  passed: boolean;
}

export interface FlowVerifyReport {
  source: string;
  viewport: FlowViewport;
  steps: StepResult[];
  passed: number;
  total: number;
  done: boolean;
  /**
   * Set when the URL redirected — almost always a login wall. A flow driven
   * against a sign-in page fails on "element not found" for every step, which
   * reads as a broken flow rather than a missing session.
   */
  redirected?: string;
  interruption?: string;
}

export const FLOW_ACTIONS = ["click", "press", "fill", "type", "focus", "hover", "wait", "scroll"] as const;
export const FLOW_ASSERTS = ["attr", "visible", "hidden", "focused", "text", "count", "value", "scroll"] as const;

function validateScrollPosition({ top, left }: { top: number; left?: number }, where: string): void {
  if (!Number.isFinite(top) || (left !== undefined && !Number.isFinite(left))) {
    throw new UsageError(`${where}: scroll requires a finite top and an optional finite left.`);
  }
}

/**
 * Reject a malformed flow before opening a browser.
 *
 * Measured 2026-08-02, both directions were wrong:
 *
 *   {"assert":"visble"}  ->  FAIL (unknown assert)   — a flow-file typo read as
 *                                                      a page defect
 *   {"action":"clik"}    ->  done: true              — a flow that performed no
 *                                                      action at all passed
 *
 * The second is the worse one: `runAction`'s switch had no default, so an
 * unrecognised action fell through silently and the step's post-conditions (none
 * given) all held. A green verdict from a flow that did nothing.
 *
 * `--allow` already refuses an unknown finding kind for exactly this reason. A
 * gate that cannot tell "your page is wrong" from "your flow file is wrong" is
 * worse than no gate.
 */
export function validateFlow(flow: Flow): void {
  if (!Array.isArray(flow.steps) || flow.steps.length === 0) {
    throw new UsageError(`flow has no steps. Expected { "steps": [ { "do": <action>, "expect": [<assert>...] } ] }.`);
  }
  flow.steps.forEach((step, i) => {
    const where = `step ${i}${step.label ? ` ("${step.label}")` : ""}`;
    const action = (step.do as { action?: string } | undefined)?.action;
    if (!action) throw new UsageError(`${where} has no "do.action". Valid actions: ${FLOW_ACTIONS.join(", ")}.`);
    if (!FLOW_ACTIONS.includes(action as (typeof FLOW_ACTIONS)[number])) {
      throw new UsageError(`${where}: unknown action "${action}". Valid actions: ${FLOW_ACTIONS.join(", ")}.`);
    }
    if (step.do.action === "scroll") validateScrollPosition(step.do, where);
    if (step.observe !== undefined) {
      const { observe } = step;
      if (!observe || typeof observe !== "object" || Array.isArray(observe)) {
        throw new UsageError(`${where}: "observe" must be an object.`);
      }
      if (
        observe.boxes !== undefined &&
        (!Array.isArray(observe.boxes) || observe.boxes.some((s) => typeof s !== "string" || !s.trim()))
      ) {
        throw new UsageError(`${where}: "observe.boxes" must be an array of non-empty selectors.`);
      }
      if (observe.screenshot !== undefined && typeof observe.screenshot !== "boolean") {
        throw new UsageError(`${where}: "observe.screenshot" must be a boolean.`);
      }
    }
    (step.expect ?? []).forEach((spec, j) => {
      const name = (spec as { assert?: string } | undefined)?.assert;
      if (!name) {
        throw new UsageError(`${where}, expect[${j}] has no "assert". Valid asserts: ${FLOW_ASSERTS.join(", ")}.`);
      }
      if (!FLOW_ASSERTS.includes(name as (typeof FLOW_ASSERTS)[number])) {
        throw new UsageError(
          `${where}, expect[${j}]: unknown assert "${name}". Valid asserts: ${FLOW_ASSERTS.join(", ")}.` +
            ` This is a flow-file error, not a page defect — it used to be reported as a failing post-condition.`,
        );
      }
      if (spec.assert === "scroll") validateScrollPosition(spec, `${where}, expect[${j}]`);
    });
  });
}

type InspectionInput = Pick<FlowStep, "expect" | "observe">;
type StepInspection = Pick<StepResult, "assertions" | "focused" | "boxes">;

function inspectFlowStep(
  { expect, observe }: InspectionInput,
  stableSelector: (element: Element) => string,
): StepInspection {
  const q = (sel: string) => document.querySelector(sel);
  const visible = (el: Element | null): boolean => {
    if (!el) return false;
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
  };
  const active = document.activeElement;
  const focused = active ? stableSelector(active) : null;
  function evaluate(s: FlowAssert): [boolean, string] {
    switch (s.assert) {
      case "attr": {
        const el = q(s.selector);
        const actual = el ? el.getAttribute(s.name) : "(no element)";
        return [el != null && actual === s.equals, String(actual)];
      }
      case "visible": {
        const el = q(s.selector);
        return [visible(el), visible(el) ? "visible" : "hidden/absent"];
      }
      case "hidden": {
        const el = q(s.selector);
        return [!visible(el), visible(el) ? "visible" : "hidden/absent"];
      }
      case "focused": {
        const el = q(s.selector);
        const ok = !!el && (el === active || el.contains(active));
        return [ok, focused ?? "(none)"];
      }
      case "text": {
        const el = q(s.selector);
        const t = el ? (el.textContent || "").replace(/\s+/g, " ").trim() : "";
        return [t.includes(s.contains), t.slice(0, 80)];
      }
      case "value": {
        const el = q(s.selector);
        const value =
          el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
            ? el.value
            : el instanceof HTMLElement && el.isContentEditable
              ? (el.textContent ?? "")
              : null;
        return [value === s.equals, value ?? "(no value)"];
      }
      case "scroll": {
        const el = s.selector === undefined ? document.scrollingElement : q(s.selector);
        if (!el) return [false, "(no scroll target)"];
        const { scrollTop, scrollLeft } = el;
        const topMatches = Math.abs(scrollTop - s.top) <= 1;
        const leftMatches = s.left === undefined || Math.abs(scrollLeft - s.left) <= 1;
        return [topMatches && leftMatches, `top=${scrollTop}, left=${scrollLeft}`];
      }
      case "count": {
        const n = document.querySelectorAll(s.selector).length;
        return [n === s.equals, String(n)];
      }
      default:
        return [false, "unknown assert"];
    }
  }

  return {
    focused,
    assertions: (expect ?? []).map((assert) => {
      const [passed, actual] = evaluate(assert);
      return { assert, passed, actual };
    }),
    ...(observe?.boxes && {
      boxes: observe.boxes.map((selector) => {
        const match = q(selector);
        if (!match) return { selector, rect: null };
        const { x, y, width, height } = match.getBoundingClientRect();
        return { selector, rect: { x, y, width, height } };
      }),
    }),
  };
}

export const FLOW_STEP_INSPECTION_SCRIPT = `(step) => { ${STABLE_SELECTOR_JS} return (${inspectFlowStep.toString()})(step, stableSelector); }`;

function scrollFlowTarget({ selector, top, left }: Extract<FlowAction, { action: "scroll" }>): boolean {
  const target = selector === undefined ? window : document.querySelector(selector);
  if (!target) return false;
  target.scrollTo({ top, left, behavior: "instant" });
  return true;
}

export const FLOW_SCROLL_SCRIPT = scrollFlowTarget.toString();

export interface FlowDriver extends KeyboardDriver {
  act(action: Exclude<FlowAction, { action: "press" }>): Promise<void>;
  inspect(step: InspectionInput): Promise<StepInspection>;
  screenshot(): Promise<string>;
}

/** Runs in-process for Playwright and in the Browser Run script runner for Kitesurf. */
export async function runFlowSteps(flow: Flow, driver: FlowDriver): Promise<StepResult[]> {
  function describeAction(a: FlowAction): string {
    switch (a.action) {
      case "click":
        return `click ${a.selector}${a.force ? " (force)" : ""}`;
      case "press":
        return `press ${a.key}${a.selector ? ` on ${a.selector}` : ""}`;
      case "fill":
        return `fill ${a.selector}`;
      case "type":
        return `type into ${a.selector}`;
      case "focus":
        return `focus ${a.selector}`;
      case "hover":
        return `hover ${a.selector}`;
      case "scroll":
        return `scroll ${a.selector ?? "page"} to top=${a.top}${a.left === undefined ? "" : `, left=${a.left}`}`;
      case "wait":
        return `wait ${a.ms}ms`;
    }
  }

  const steps: StepResult[] = [];
  let screenshotBytes = 0;
  for (let i = 0; i < flow.steps.length; i++) {
    const step = flow.steps[i]!;
    const res: StepResult = {
      index: i,
      label: step.label ?? describeAction(step.do),
      action: describeAction(step.do),
      assertions: [],
      passed: true,
    };
    try {
      const action = step.do;
      if (action.action === "press") await driver.press(action.key, action.selector);
      else await driver.act(action);
    } catch (e) {
      res.actionError = String(e).split("\n")[0]!.slice(0, 120);
      res.passed = false;
    }
    if (!res.actionError) {
      try {
        Object.assign(res, await driver.inspect({ expect: step.expect, observe: step.observe }));
        res.passed = res.assertions.every((assertion) => assertion.passed);
        if (step.observe?.screenshot) {
          const png = await driver.screenshot();
          screenshotBytes += png.length;
          if (screenshotBytes > 8 * 1024 * 1024) throw new Error("Combined base64 screenshots exceeded 8 MiB");
          res.screenshot = png;
        }
      } catch (error) {
        res.observationError = String(error).split("\n")[0]!.slice(0, 250);
        res.passed = false;
      }
    }
    steps.push(res);
    if (!res.passed) break; // stop at the first unmet post-condition
  }
  return steps;
}

export function summarizeFlow(source: string, flow: Flow, steps: StepResult[], redirected?: string): FlowVerifyReport {
  const passed = steps.filter((step) => step.passed).length;
  const total = flow.steps.length;
  return {
    source,
    viewport: flow.viewport ?? DEFAULT_FLOW_VIEWPORT,
    steps,
    passed,
    total,
    done: steps.length === total && passed === total && !redirected,
    ...(redirected ? { redirected } : {}),
  };
}

export function flowHeadline(report: FlowVerifyReport): string {
  return `${report.done ? "DONE" : "FAILED"} (${report.passed}/${report.total} steps)`;
}
