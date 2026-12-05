import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { parseViewportMeta, zoomBlocked } from "@mizchi/vlmkit-judge/mobile.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type InspectKitesurfPage, type KitesurfPage } from "./kitesurf-flow.ts";
import { pageFields, reply, viewportHeight, viewportWidth } from "./kitesurf-static.ts";

const gestureKind = z.enum(["tap", "swipe-left", "swipe-right"]);
type Gesture = z.infer<typeof gestureKind>;
type Point = { x: number; y: number };
type TouchEvidence = {
  events: { type: string; trusted: boolean; pointerType?: string; activeTouches?: number }[];
  scrollLeftDelta: number;
  scrollTopDelta: number;
  stateChanged: boolean;
};
type TouchWindow = Window & { __vlmkitTouchProbe?: { target: Element; finish(): TouchEvidence } };

function beginTouchProbe(selector: string | null, gesture: Gesture) {
  const types = [
    "touchstart",
    "touchmove",
    "touchend",
    "touchcancel",
    "pointerdown",
    "pointermove",
    "pointerup",
    "pointercancel",
    "click",
  ];
  const matches = selector ? [...document.querySelectorAll(selector)] : [];
  if (selector && matches.length !== 1) throw new Error("The gesture selector must match exactly one element");
  const target = matches[0] ?? document.createElement("div");
  const isCanary = !selector;
  if (isCanary) {
    (target as HTMLElement).style.cssText =
      "position:fixed;left:12px;top:12px;width:56px;height:56px;z-index:2147483647;touch-action:none";
    document.body.append(target);
  } else {
    target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  }
  const rect = target.getBoundingClientRect();
  const left = Math.max(0, rect.left),
    right = Math.min(innerWidth, rect.right);
  const top = Math.max(0, rect.top),
    bottom = Math.min(innerHeight, rect.bottom);
  if (right <= left || bottom <= top) throw new Error("The gesture target has no visible box");
  const point = (fraction: number) => ({ x: left + (right - left) * fraction, y: (top + bottom) / 2 });
  const from = point(gesture === "tap" ? 0.5 : gesture === "swipe-left" ? 0.8 : 0.2);
  const to = point(gesture === "tap" ? 0.5 : gesture === "swipe-left" ? 0.2 : 0.8);
  const hit = document.elementFromPoint(from.x, from.y);
  if (!hit || !target.contains(hit)) throw new Error("The gesture target is covered at its start point");
  const events: TouchEvidence["events"] = [];
  function record(event: Event) {
    if (events.length === 40) return;
    const { pointerType, touches } = event as Event & { pointerType?: string; touches?: TouchList };
    events.push({
      type: event.type,
      trusted: event.isTrusted,
      ...(pointerType ? { pointerType } : {}),
      ...(touches ? { activeTouches: touches.length } : {}),
    });
  }
  for (const type of types) target.addEventListener(type, record, true);
  const leftBefore = target.scrollLeft;
  const topBefore = target.scrollTop;
  const state = () =>
    [
      target.getAttribute("aria-expanded"),
      target.getAttribute("aria-pressed"),
      target.getAttribute("aria-checked"),
      target.textContent?.trim().slice(0, 200),
    ].join("\n");
  const before = state();
  (window as TouchWindow).__vlmkitTouchProbe = {
    target: hit,
    finish() {
      for (const type of types) target.removeEventListener(type, record, true);
      if (isCanary) target.remove();
      return {
        events,
        scrollLeftDelta: target.scrollLeft - leftBefore,
        scrollTopDelta: target.scrollTop - topBefore,
        stateChanged: state() !== before,
      };
    },
  };
  return { from, to };
}

function syntheticTouch(points: Point[]) {
  const probe = (window as TouchWindow).__vlmkitTouchProbe;
  if (!probe) throw new Error("Touch probe was not initialized");
  for (const [index, point] of points.entries()) {
    const phase = index === 0 ? "start" : index === points.length - 1 ? "end" : "move";
    const pointer = phase === "start" ? "down" : phase === "end" ? "up" : "move";
    const init = { bubbles: true, composed: true, cancelable: true, ...point, clientX: point.x, clientY: point.y };
    const contact = {
      identifier: 1,
      target: probe.target,
      clientX: point.x,
      clientY: point.y,
      pageX: window.scrollX + point.x,
      pageY: window.scrollY + point.y,
      screenX: point.x,
      screenY: point.y,
      radiusX: 1,
      radiusY: 1,
      rotationAngle: 0,
      force: phase === "end" ? 0 : 0.5,
    };
    const touch = typeof Touch === "function" ? new Touch(contact) : (contact as Touch);
    const touches = phase === "end" ? [] : [touch];
    probe.target.dispatchEvent(
      new PointerEvent(`pointer${pointer}`, {
        ...init,
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
        button: phase === "move" ? -1 : 0,
        buttons: phase === "end" ? 0 : 1,
      }),
    );
    probe.target.dispatchEvent(
      new TouchEvent(`touch${phase}`, {
        ...init,
        touches,
        targetTouches: touches,
        changedTouches: [touch],
      }),
    );
  }
}

async function runGesture(page: KitesurfPage, selector: string | null, kind: Gesture, mode: "native" | "synthetic") {
  const { from, to } = await page.evaluate<{ from: Point; to: Point }>(
    `(${beginTouchProbe.toString()})(${JSON.stringify(selector)}, ${JSON.stringify(kind)})`,
  );
  const points = [from];
  if (kind !== "tap") {
    for (let i = 1; i <= 6; i++) points.push({ x: from.x + ((to.x - from.x) * i) / 6, y: from.y });
  }
  let error: string | undefined;
  try {
    if (mode === "synthetic") {
      await page.evaluate(`(${syntheticTouch.toString()})(${JSON.stringify([...points, to])})`);
    } else {
      await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...from, id: 0 }] });
      for (const point of points.slice(1)) {
        await page.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...point, id: 0 }] });
        await page.delay(16);
      }
      await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await page.delay(100);
  } catch (cause) {
    error = (cause instanceof Error ? cause.message : String(cause)).slice(0, 500);
  }
  const evidence = await page.evaluate<TouchEvidence>("window.__vlmkitTouchProbe.finish()");
  const touchEvents = evidence.events.filter(
    ({ type, trusted, pointerType }) =>
      trusted === (mode === "native") && (type.startsWith("touch") || pointerType === "touch"),
  );
  const delivered =
    !error &&
    touchEvents.some(({ type }) => /^(touchstart|pointerdown)$/.test(type)) &&
    touchEvents.some(({ type }) => /^(touchend|touchcancel|pointerup|pointercancel)$/.test(type));
  return { ...evidence, delivered, ...(error ? { error } : {}) };
}

export function registerKitesurfMobile(server: McpServer, inspect: InspectKitesurfPage): void {
  server.registerTool(
    "check_mobile",
    {
      description:
        "Measure the mobile viewport and probe native touch delivery or explicitly replay DOM touch handlers.",
      inputSchema: z.strictObject({
        source: pageFields.source,
        timeout: pageFields.timeout,
        viewport: z.strictObject({ width: viewportWidth, height: viewportHeight }).default({ width: 390, height: 844 }),
        gesture: z
          .strictObject({
            selector: z.string().min(1).max(300),
            kind: gestureKind.default("tap"),
            mode: z.enum(["native", "synthetic"]).default("native"),
          })
          .optional(),
      }),
    },
    async ({ gesture, ...options }) => {
      let emulationError: string | undefined;
      const { url, data } = await inspect(
        { ...options, mobile: true },
        async (page) => {
          const capabilities = await page.evaluate<{
            width: number;
            height: number;
            maxTouchPoints: number | null;
            coarsePointer: boolean;
            viewportMeta: string | null;
          }>(`({
        width: innerWidth, height: innerHeight, maxTouchPoints: navigator.maxTouchPoints ?? null,
        coarsePointer: matchMedia("(pointer: coarse)").matches,
        viewportMeta: document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? null
      })`);
          const currentUrl = await page.evaluate<string>("location.href");
          if (describeRedirect(options.source, currentUrl)) return { capabilities };
          const blocked = page.blockRequests();
          const native = await runGesture(page, null, "tap", "native");
          const replay =
            gesture && (native.delivered || gesture.mode === "synthetic")
              ? { ...gesture, ...(await runGesture(page, gesture.selector, gesture.kind, gesture.mode)) }
              : undefined;
          return { capabilities, native, replay, blockedRequests: blocked() };
        },
        async (cdp) => {
          try {
            await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
          } catch (error) {
            emulationError = (error instanceof Error ? error.message : String(error)).slice(0, 500);
          }
        },
      );
      const redirected = describeRedirect(options.source, url);
      const coverage = data.replay?.mode === "synthetic" ? "dom-touch-handlers" : "native-touch";
      const reason =
        redirected ??
        (!data.native?.delivered && gesture?.mode !== "synthetic"
          ? "Kitesurf did not deliver a trusted touch event to the test target"
          : data.replay && (!data.replay.delivered || data.replay.error)
            ? "The requested gesture was not fully observed"
            : undefined);
      return reply(
        "check_mobile",
        {
          source: options.source,
          url,
          viewport: options.viewport,
          coverage,
          verdict: reason ? "not-judged" : data.blockedRequests ? "partial" : "measured",
          ...data,
          ...(gesture && !data.replay ? { gesture } : {}),
          zoomRestriction: zoomBlocked(parseViewportMeta(data.capabilities.viewportMeta)),
          ...(emulationError ? { emulationError } : {}),
          ...(reason ? { reason } : {}),
        },
        reason !== undefined,
      );
    },
  );
}
