import { TRACKED_PROPERTIES } from "@mizchi/vlmkit-core/computed-style-capture.ts";
import { applyDriftAllowRules, type DriftAllowRule } from "./drift-exemption.ts";
import type { InstanceDelta, InstanceEntry } from "./component-consistency.ts";

/**
 * The properties that say "this is the same component", with `width` and `height`
 * deliberately left out.
 *
 * Two instances of one component holding different copy have different computed
 * heights — the text wraps — and that is not drift. The size difference is already
 * reported as `bboxDeltas`, where a reader can see it and judge; folding it into the
 * style comparison would put the content difference straight back into the verdict
 * this exists to keep it out of.
 */
export const STYLE_PROPERTIES = [
  ...TRACKED_PROPERTIES.filter((prop) => prop !== "width" && prop !== "height"),
  // `outline` is not in the shared list, and its absence was load-bearing: a dogfood
  // agent distinguished a variant with `outline: 3px solid #2255cc` and the gate
  // answered "every tracked computed style matches — different content, not drift" at
  // a 12.50% pixel difference. It is a styling difference; it just was not looked at.
  "outline-width",
  "outline-style",
  "outline-color",
  "outline-offset",
];
/**
 * Style differences split into the ones that count and the ones an `--allow` rule
 * declared deliberate. Records which rules fired so an unused one can be reported.
 */
export function splitDeltas(
  cand: Pick<InstanceEntry, "style" | "classList">,
  reference: Pick<InstanceEntry, "style">,
  rules: readonly DriftAllowRule[],
  used: Set<string>,
): Pick<InstanceDelta, "styleDeltas" | "exemptedStyleDeltas"> {
  const all = STYLE_PROPERTIES.flatMap((property) => {
    const ref = reference.style?.[property];
    const value = cand.style?.[property];
    return ref !== undefined && value !== undefined && ref !== value
      ? [{ property, reference: ref, candidate: value }]
      : [];
  });
  // Matched against the instance's own tag + classes rather than the gate's
  // `--selector`, so `@.card--featured` can pick out one instance of several.
  const applied = applyDriftAllowRules(all, cand.classList ?? "", rules);
  for (const raw of applied.usedRaw) used.add(raw);
  return { styleDeltas: applied.styleDeltas, exemptedStyleDeltas: applied.exempted };
}
