import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import {
  DISCOVER_SCRIPT,
  FOCUS_SAMPLE_SCRIPT,
  activationKeyForRole,
  ariaDelta,
  ariaSnapshotScript,
  type AriaSnapshot,
  type DiscoveredElement,
} from "@mizchi/vlmkit-markup/inspect/interaction-measurement.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type InspectKitesurfPage, type KitesurfPage } from "./kitesurf-flow.ts";
import { pageFields, reply } from "./kitesurf-static.ts";

type ProbeTarget = Omit<DiscoveredElement, "blurredStyle">;

function focusProbeTarget(index: number) {
  const matches = document.querySelectorAll(`[data-vlmkit-ix="${index}"]`);
  if (matches.length !== 1) return "target missing or ambiguous";
  const element = matches[0];
  if (!(element instanceof HTMLElement)) return "target is not focusable";
  if (element.closest('a[href], form, :disabled, [aria-disabled="true"], [inert]'))
    return "navigation, form or disabled control";
  element.focus();
  if (document.activeElement === element || element.contains(document.activeElement)) return null;
  const nested = element.querySelector<HTMLElement>(
    '[tabindex="0"], [role="option"][tabindex], [role="gridcell"][tabindex]',
  );
  if (nested?.closest('a[href], form, :disabled, [aria-disabled="true"], [inert]')) return "nested control skipped";
  nested?.focus();
  return element.contains(document.activeElement) ? null : "target did not receive focus";
}

async function activate(page: KitesurfPage, item: ProbeTarget, settleMs: number, sourceUrl: string) {
  const key = activationKeyForRole(item.role);
  if (!key || item.declaresNoOp) return { status: "skipped", reason: "no activation for this control" };
  const selected = await page.evaluate<string | null>(`(${focusProbeTarget.toString()})(${item.index})`);
  if (selected !== null) return { status: "skipped", reason: selected };
  const snapshot = () => page.evaluate<AriaSnapshot | null>(ariaSnapshotScript(item.index));
  const before = await snapshot();
  if (!before) return { status: "not-judged", reason: "target was removed on focus" };
  const focusBefore = await page.evaluate<{ fingerprint: string } | null>(FOCUS_SAMPLE_SCRIPT);
  await page.press(key === " " ? "Space" : key);
  if (settleMs) await page.delay(settleMs);
  const activeUrl = await page.evaluate<string>("location.href");
  if (activeUrl !== sourceUrl) return { status: "partial", navigation: activeUrl };
  const after = await snapshot();
  if (!after) return { status: "partial", reason: "target was replaced or removed on activation" };
  const focusAfter = await page.evaluate<{ ix: number | null; fingerprint: string } | null>(FOCUS_SAMPLE_SCRIPT);
  const delta = ariaDelta(before, after);
  const controlsBecameVisible = before.controls?.visible === false && after.controls?.visible === true;
  const layoutChanged = before.layoutSignature !== after.layoutSignature;
  const liveRegionChanged = before.liveText !== after.liveText;
  const focusChanged = focusBefore?.fingerprint !== focusAfter?.fingerprint;
  let escape: { closed: boolean; focusReturned: boolean } | undefined;
  if (delta.expanded?.[1] === "true" || delta.open?.[1] === "true" || controlsBecameVisible) {
    await page.press("Escape");
    if (settleMs) await page.delay(settleMs);
    const escaped = await snapshot();
    const focus = await page.evaluate<{ ix: number | null } | null>(FOCUS_SAMPLE_SCRIPT);
    escape = {
      closed: Boolean(escaped && escaped.expanded !== "true" && !escaped.open && !escaped.controls?.visible),
      focusReturned: focus?.ix === item.index,
    };
  }
  return {
    status:
      Object.keys(delta).length || controlsBecameVisible || layoutChanged || liveRegionChanged || focusChanged
        ? "changed"
        : "no-observable-change",
    key: key === " " ? "Space" : key,
    ariaDelta: delta,
    controlsBecameVisible,
    layoutChanged,
    liveRegionChanged,
    focusChanged,
    ...(escape ? { escape } : {}),
  };
}

export function registerKitesurfInteractions(server: McpServer, inspect: InspectKitesurfPage): void {
  server.registerTool(
    "check_interactions",
    {
      description:
        "Discover interactive controls and probe their keyboard activation, ARIA changes and Escape behavior.",
      inputSchema: z.strictObject({
        source: pageFields.source,
        viewport: pageFields.viewport,
        timeout: pageFields.timeout,
        selector: z.string().min(1).max(300).optional(),
        maxElements: z.number().int().min(1).max(16).default(8),
        settleMs: z.number().int().min(0).max(500).default(120),
      }),
    },
    async ({ selector, maxElements, settleMs, ...options }) => {
      const { url, data } = await inspect(options, async (page) => {
        const initialUrl = await page.evaluate<string>("location.href");
        if (describeRedirect(options.source, initialUrl))
          return { discovered: 0, capped: 0, elements: [], blockedRequests: 0 };
        const discovery = await page.evaluate<{ total: number; items: ProbeTarget[] }>(`(() => {
          const selector = ${JSON.stringify(selector ?? null)};
          const discovered = (${DISCOVER_SCRIPT}).filter(({index}) => !selector
            || document.querySelector('[data-vlmkit-ix="' + index + '"]').matches(selector));
          return {
            total: discovered.length,
            items: discovered.slice(0, ${maxElements}).map(({blurredStyle, ...item}) => item)
          };
        })()`);
        const blocked = page.blockRequests();
        const elements = [];
        let interruption: string | undefined;
        for (const item of discovery.items) {
          try {
            const activation = await activate(page, item, settleMs, initialUrl);
            elements.push({ ...item, activation });
            if ("navigation" in activation) {
              interruption = "The page navigated during the probe";
              break;
            }
          } catch (error) {
            interruption = (error instanceof Error ? error.message : String(error)).slice(0, 500);
            break;
          }
        }
        return {
          discovered: discovery.total,
          capped: discovery.total - discovery.items.length,
          elements,
          blockedRequests: blocked(),
          ...(interruption ? { interruption } : {}),
        };
      });
      const redirected = describeRedirect(options.source, url);
      const measured = data.elements.some(({ activation }) =>
        ["changed", "no-observable-change"].includes(activation.status),
      );
      const verdict =
        redirected || !measured
          ? "not-judged"
          : data.interruption ||
              data.capped ||
              data.blockedRequests ||
              data.elements.some(({ activation }) => ["partial", "not-judged"].includes(activation.status))
            ? "partial"
            : "measured";
      return reply(
        "check_interactions",
        {
          source: options.source,
          url,
          viewport: options.viewport,
          coverage: "keyboard-activation",
          verdict,
          ...data,
          ...(redirected ? { redirected } : {}),
          ...(!redirected && !measured && !data.interruption ? { reason: "No keyboard activation was measured" } : {}),
        },
        verdict === "not-judged",
      );
    },
  );
}
