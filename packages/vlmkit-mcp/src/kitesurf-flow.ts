import {
  A11Y_FOCUS_ORDER_SAMPLE_SCRIPT,
  FOCUS_ORDER_STATIC_STYLES,
  collectFocusSteps,
  type FocusOrderSample,
} from "@mizchi/vlmkit-markup/a11y-focus-order-measurement.ts";
import {
  FLOW_SCROLL_SCRIPT,
  FLOW_STEP_INSPECTION_SCRIPT,
  runFlowSteps,
  type Flow,
  type FlowAction,
} from "@mizchi/vlmkit-markup/inspect/flow-steps.ts";
import type { KeyboardDriver } from "@mizchi/vlmkit-markup/inspect/keyboard-driver.ts";
import {
  scrollBehaviorScript,
  type ScrollBehaviorInput,
} from "@mizchi/vlmkit-markup/inspect/scroll-behavior-measurement.ts";

export type KitesurfCdp = {
  send: <T = unknown>(method: string, params: Record<string, unknown>) => Promise<T>;
  on: <E extends keyof KitesurfEvents>(event: E, handler: (event: KitesurfEvents[E]) => void) => void;
  signal?: AbortSignal;
};

interface KitesurfEvents {
  "Fetch.requestPaused": { requestId: string; request: { url: string }; resourceType: string };
  "Runtime.consoleAPICalled": {
    type: string;
    args: { value?: unknown; description?: string }[];
    stackTrace?: { callFrames: { url: string }[] };
  };
  "Runtime.exceptionThrown": {
    exceptionDetails: { text: string; url?: string; exception?: { description?: string } };
  };
  "Network.responseReceived": { type?: string; response: { url: string; status: number } };
}

interface PageInput {
  source: string;
  viewport: NonNullable<Flow["viewport"]>;
  resourceOrigins: string[];
  mobile?: boolean;
}

export interface KitesurfPage extends KeyboardDriver {
  send: KitesurfCdp["send"];
  evaluate: <T>(expression: string, awaitPromise?: boolean) => Promise<T>;
  poll: <T>(read: () => Promise<T | null>, message: string) => Promise<T>;
  delay: (ms: number) => Promise<void>;
  focus: (selector: string) => Promise<void>;
  blockRequests: () => () => number;
}

export type InspectKitesurfPage = <T>(
  options: Pick<PageInput, "source" | "viewport" | "mobile"> & { timeout?: number },
  run: (page: KitesurfPage) => Promise<T>,
  beforeLoad?: (cdp: KitesurfCdp) => Promise<void>,
) => Promise<{ url: string; data: T }>;

export function kitesurfKey(keyName: string) {
  const keys: Record<string, number> = {
    Tab: 9,
    Enter: 13,
    Escape: 27,
    Space: 32,
    PageUp: 33,
    PageDown: 34,
    End: 35,
    Home: 36,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    Backspace: 8,
    Delete: 46,
  };
  const code = keyName === "Shift+Tab" ? "Tab" : keyName;
  if (!Object.hasOwn(keys, code)) throw new Error(`Kitesurf does not support the key "${keyName}"`);
  return {
    code,
    key: code === "Space" ? " " : code,
    windowsVirtualKeyCode: keys[code]!,
    modifiers: keyName === "Shift+Tab" ? 8 : 0,
    ...(code === "Enter" ? { text: "\r" } : code === "Space" ? { text: " " } : {}),
  };
}

// Browser Run executes this function in its CDP runner. All its dependencies are passed in.
async function withScriptPage<T>(
  cdp: KitesurfCdp,
  { source, viewport, resourceOrigins, mobile = false }: PageInput,
  work: (page: KitesurfPage) => Promise<{ steps: T; interruption?: string }>,
  keyFor: typeof kitesurfKey,
  beforeLoad?: (cdp: KitesurfCdp) => Promise<void>,
) {
  const { send, on, signal } = cdp;
  const origin = new URL(source).origin;
  const allowedResources = new Set([origin, ...resourceOrigins]);
  const delay = (ms: number) => {
    if (!signal) return new Promise<void>((resolve) => setTimeout(resolve, ms));
    signal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, ms);
      signal.addEventListener("abort", abort, { once: true });
    });
  };
  let interceptedPage = false;
  let interceptionError: unknown;
  let requestsBlocked = false;
  let blockedRequests = 0;
  on("Fetch.requestPaused", ({ requestId, request, resourceType }) => {
    const url = new URL(request.url);
    const document = resourceType === "Document";
    if (requestsBlocked) blockedRequests++;
    const allowed =
      !requestsBlocked &&
      url.protocol === "https:" &&
      (document ? url.origin === origin : allowedResources.has(url.origin));
    if (allowed && document) interceptedPage = true;
    void send(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", {
      requestId,
      ...(allowed ? {} : { errorReason: "BlockedByClient" }),
    }).catch((error: unknown) => {
      interceptionError = error;
    });
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  if (beforeLoad) await beforeLoad(cdp);

  async function evaluate<T>(expression: string, awaitPromise?: boolean): Promise<T> {
    if (interceptionError) throw interceptionError;
    const { result, exceptionDetails } = await send<{
      result: { value: T; description?: string };
      exceptionDetails?: { text: string };
    }>("Runtime.evaluate", { expression, returnByValue: true, ...(awaitPromise && { awaitPromise }) });
    if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
    return result.value;
  }
  async function poll<T>(read: () => Promise<T | null>, message: string): Promise<T> {
    const deadline = Date.now() + 5000;
    do {
      const result = await read();
      if (result !== null) return result;
      await delay(50);
    } while (Date.now() < deadline);
    throw new Error(message);
  }

  await send("Emulation.setDeviceMetricsOverride", {
    ...viewport,
    deviceScaleFactor: 1,
    mobile,
  });
  const navigation = await send<{ errorText?: string }>("Page.navigate", { url: source });
  if (navigation.errorText) throw new Error(navigation.errorText);
  const url = await poll(
    () =>
      evaluate<string | null>(
        `location.origin === ${JSON.stringify(origin)} && document.readyState !== "loading" ? location.href : null`,
      ),
    "Kitesurf did not load the requested page",
  );
  if (!interceptedPage) throw new Error("Kitesurf did not intercept the document request");

  function focusElement(selector: string) {
    const element = document.querySelector(selector);
    if (!element) return null;
    if (element instanceof HTMLElement || element instanceof SVGElement) element.focus();
    return true;
  }

  async function focus(selector: string) {
    await poll(
      () => evaluate<boolean | null>(`(${focusElement.toString()})(${JSON.stringify(selector)})`),
      `Could not focus ${selector}`,
    );
  }

  async function press(keyName: string, selector?: string) {
    const { text, ...event } = keyFor(keyName);
    if (selector) await focus(selector);
    const shift = { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 };
    if (event.modifiers) await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...shift, modifiers: 8 });
    try {
      await send("Input.dispatchKeyEvent", {
        type: text === undefined ? "rawKeyDown" : "keyDown",
        ...event,
        ...(text === undefined ? {} : { text, unmodifiedText: text }),
      });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    } finally {
      if (event.modifiers) await send("Input.dispatchKeyEvent", { type: "keyUp", ...shift, modifiers: 0 });
    }
  }

  const result = await work({
    send,
    evaluate,
    poll,
    delay,
    focus,
    press,
    blockRequests: () => {
      requestsBlocked = true;
      return () => blockedRequests;
    },
  });
  const interruption = result.interruption ?? (signal?.aborted ? String(signal.reason).slice(0, 500) : undefined);
  if (interceptionError && !interruption) throw interceptionError;
  return { url, ...result, interruption };
}

async function driveFlow(
  { send, evaluate, poll, delay, focus, press }: KitesurfPage,
  flow: Flow,
  run: typeof runFlowSteps,
  inspection: string,
  scroll: string,
) {
  function actionTarget(action: Extract<FlowAction, { action: "click" | "hover" }>) {
    const element = document.querySelector(action.selector);
    if (!element) return null;
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rect = element.getBoundingClientRect();
    const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
    const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
    if (!rect.width || !rect.height || x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) return null;
    if (action.action === "click" && action.force) return { x, y };
    if (action.action === "click" && element.closest(':disabled, [aria-disabled="true"]')) return null;
    return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  }

  function prepareEditable({ selector, action }: { selector: string; action: "fill" | "type" }) {
    const el = document.querySelector(selector);
    if (!el) return null;
    const formField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    if (
      !(el instanceof HTMLElement) ||
      (!formField && !el.isContentEditable) ||
      (el instanceof HTMLInputElement && !["text", "search", "tel", "url", "password"].includes(el.type))
    )
      throw new Error(`Expected an editable text field at ${selector}`);
    if (el.closest(':disabled, [aria-disabled="true"]') || (formField && el.readOnly)) {
      throw new Error(`Cannot edit a disabled or read-only field at ${selector}`);
    }
    if (!el.getClientRects().length || getComputedStyle(el).visibility !== "visible") return null;
    el.focus();
    if (document.activeElement !== el) return null;
    if (action === "fill") {
      if (formField) el.select();
      else {
        const selection = window.getSelection();
        if (!selection) throw new Error(`Could not select editable text at ${selector}`);
        selection.selectAllChildren(el);
      }
    }
    return true;
  }

  async function edit(action: Extract<FlowAction, { action: "fill" | "type" }>) {
    const target = { selector: action.selector, action: action.action };
    await poll(
      () => evaluate<boolean | null>(`(${prepareEditable.toString()})(${JSON.stringify(target)})`),
      `Could not focus editable field ${action.selector}`,
    );
    if (action.action === "fill") {
      if (action.value) await send("Input.insertText", { text: action.value });
      else await press("Backspace");
      return;
    }
    for (const character of Array.from(action.text)) {
      if (character === "\n") await press("Enter");
      else if (/^[\x20-\x7e]$/.test(character)) {
        const key = character.toUpperCase();
        const code = /^[A-Z]$/.test(key) ? `Key${key}` : /^[0-9]$/.test(key) ? `Digit${key}` : "";
        const event = { key: character, code, windowsVirtualKeyCode: key.charCodeAt(0) };
        await send("Input.dispatchKeyEvent", { type: "keyDown", ...event, text: character, unmodifiedText: character });
        await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
      } else await send("Input.insertText", { text: character });
    }
  }

  const steps = await run(flow, {
    press,
    async act(action) {
      switch (action.action) {
        case "wait":
          return delay(action.ms);
        case "focus":
          return focus(action.selector);
        case "fill":
        case "type":
          return edit(action);
        case "scroll":
          await poll(
            async () => (await evaluate<boolean>(`(${scroll})(${JSON.stringify(action)})`)) || null,
            `Could not find scroll target ${action.selector}`,
          );
          return;
        case "click":
        case "hover": {
          const point = await poll(
            () => evaluate<{ x: number; y: number } | null>(`(${actionTarget.toString()})(${JSON.stringify(action)})`),
            `Could not ${action.action} ${action.selector}`,
          );
          await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
          if (action.action === "click") {
            const pointer = { ...point, button: "left", clickCount: 1 };
            await send("Input.dispatchMouseEvent", { type: "mousePressed", ...pointer });
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...pointer });
          }
          return;
        }
        default:
          throw new Error("Unsupported Kitesurf flow action");
      }
    },
    inspect: (step) => evaluate(`(${inspection})(${JSON.stringify(step)})`),
    async screenshot() {
      const { data } = await send<{ data?: string }>("Page.captureScreenshot", { format: "png" });
      if (!data?.startsWith("iVBORw0KGgo")) throw new Error("Kitesurf did not return a PNG screenshot");
      return data;
    },
  });
  return { steps };
}

async function walkFocus(
  { evaluate, press }: KitesurfPage,
  maxSteps: number,
  collect: typeof collectFocusSteps,
  sample: string,
  styles: string,
) {
  await evaluate(`(() => {
    const style = document.createElement("style");
    style.textContent = ${JSON.stringify(styles)};
    document.head.appendChild(style);
  })()`);
  let interruption: string | undefined;
  const steps = await collect(
    {
      async press(key, selector) {
        try {
          await press(key, selector);
        } catch (error) {
          interruption = String(error);
        }
      },
      async sampleFocus() {
        if (interruption) return null;
        try {
          return await evaluate<FocusOrderSample | null>(sample);
        } catch (error) {
          interruption = String(error);
          return null;
        }
      },
    },
    maxSteps,
  );
  return { steps, ...(interruption ? { interruption: interruption.slice(0, 500) } : {}) };
}

function pageScript(page: PageInput, work: string): string {
  return `(cdp) => (${withScriptPage.toString()})(cdp, ${JSON.stringify(page)}, ${work}, ${kitesurfKey.toString()})`;
}

export function kitesurfFlowScript(page: PageInput, flow: Flow): string {
  const work = `(page) => (${driveFlow.toString()})(page, ${JSON.stringify(flow)}, ${runFlowSteps.toString()}, ${JSON.stringify(FLOW_STEP_INSPECTION_SCRIPT)}, ${JSON.stringify(FLOW_SCROLL_SCRIPT)})`;
  return pageScript(page, work);
}

export function runKitesurfFlow(cdp: KitesurfCdp, page: PageInput, flow: Flow) {
  return withScriptPage(
    cdp,
    page,
    (target) => driveFlow(target, flow, runFlowSteps, FLOW_STEP_INSPECTION_SCRIPT, FLOW_SCROLL_SCRIPT),
    kitesurfKey,
  );
}

export function kitesurfFocusScript(page: PageInput, maxSteps: number): string {
  const work = `(page) => (${walkFocus.toString()})(page, ${maxSteps}, ${collectFocusSteps.toString()}, ${JSON.stringify(A11Y_FOCUS_ORDER_SAMPLE_SCRIPT)}, ${JSON.stringify(FOCUS_ORDER_STATIC_STYLES)})`;
  return pageScript(page, work);
}

export function runKitesurfFocus(cdp: KitesurfCdp, page: PageInput, maxSteps: number) {
  return withScriptPage(
    cdp,
    page,
    (target) =>
      walkFocus(target, maxSteps, collectFocusSteps, A11Y_FOCUS_ORDER_SAMPLE_SCRIPT, FOCUS_ORDER_STATIC_STYLES),
    kitesurfKey,
  );
}

type ScrollMeasurement = Omit<ScrollBehaviorInput, "source">;

async function measureScroll({ evaluate }: KitesurfPage, script: string) {
  return { steps: [await evaluate<ScrollMeasurement>(script, true)] };
}

export function kitesurfScrollScript(page: PageInput, maxElements: number): string {
  const work = `(page) => (${measureScroll.toString()})(page, ${JSON.stringify(scrollBehaviorScript(maxElements))})`;
  return pageScript(page, work);
}

export function runKitesurfScroll(cdp: KitesurfCdp, page: PageInput, maxElements: number) {
  return withScriptPage(cdp, page, (target) => measureScroll(target, scrollBehaviorScript(maxElements)), kitesurfKey);
}

export async function inspectKitesurfPage<T>(
  cdp: KitesurfCdp,
  page: PageInput,
  run: (target: KitesurfPage) => Promise<T>,
  beforeLoad?: (cdp: KitesurfCdp) => Promise<void>,
): Promise<{ url: string; data: T }> {
  const { url, steps } = await withScriptPage(
    cdp,
    page,
    async (target) => ({ steps: await run(target) }),
    kitesurfKey,
    beforeLoad,
  );
  return { url, data: steps };
}

export async function captureKitesurfViewport(page: KitesurfPage): Promise<string> {
  const { data } = await page.send<{ data?: string }>("Page.captureScreenshot", { format: "png" });
  if (!data) throw new Error("Kitesurf returned an empty screenshot");
  if (data.length > 4 * 1024 * 1024) throw new Error("Kitesurf screenshot exceeds the 4 MiB base64 limit");
  return data;
}

export function waitForKitesurfLoad(page: KitesurfPage): Promise<true> {
  return page.poll(
    () => page.evaluate<true | null>('document.readyState === "complete" ? true : null'),
    "Kitesurf did not complete the document load",
  );
}
