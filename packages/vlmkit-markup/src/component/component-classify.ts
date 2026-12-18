/**
 * Deterministic component-kind classification from bbox pixel stats.
 *
 * The pairing gates grew bottom-up (hairline geometry, fill distance)
 * as stopgaps for nonsense pairs like text↔divider. The principled
 * constraint is *kind identity*: a text run, a solid block, and a
 * photo are different things and should not pair. A VLM could name
 * kinds semantically ("button", "nav"), but every measured attempt to
 * make a VLM assert facts about regions it must locate itself has
 * failed (fabricated deltas, wrong attribution) — whereas kind is
 * computable from the pixels we already have, on both sides, for free.
 *
 * Kinds are coarse on purpose:
 *   - hairline: ≤2px in either dimension (rules, dividers)
 *   - solid:    one quantized color dominates the bbox
 *   - text:     a dominant background plus high-frequency ink runs
 *   - image:    many colors, no dominant background (photos, gradients)
 *   - mixed:    everything else — a wildcard that never gates
 *
 * The classification is used two ways with different bars:
 *   - Kickback labels (always): "[text]" on a missing/extra item stops
 *     the reader from "fixing" a heading by deleting it (S7 leg-5).
 *   - Pairing gate (only when BOTH sides are `confident`): a confident
 *     solid must not pair with a confident text/image. Border cases
 *     are deliberately not confident — a wrong hard gate creates fake
 *     missing/extra pairs, which is worse than an occasional odd pair.
 */

export type ComponentKind = "hairline" | "solid" | "text" | "image" | "mixed";

export interface ComponentKindInfo {
  kind: ComponentKind;
  /** True only well inside the thresholds; gates require it. */
  confident: boolean;
}

/** Quantize an RGB pixel to a 4-bit-per-channel bucket key. */
function bucket(r: number, g: number, b: number): number {
  return ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
}

export function classifyRegion(
  data: Uint8Array,
  imageWidth: number,
  bbox: { top: number; left: number; width: number; height: number },
): ComponentKindInfo {
  if (bbox.width <= 2 || bbox.height <= 2) {
    return { kind: "hairline", confident: true };
  }

  // Keep horizontal neighbours intact. Skipping every other column can turn
  // alternating ink and background pixels into an apparently solid block.
  const rows = Math.min(bbox.height, Math.ceil(40_000 / bbox.width));
  const rowStep = (bbox.height - 1) / Math.max(1, rows - 1);
  const samples = rows * bbox.width;
  const pairs = rows * (bbox.width - 1);
  const counts = new Map<number, number>();
  let transitions = 0;
  let bigJumps = 0;
  for (let row = 0; row < rows; row++) {
    const y = bbox.top + Math.round(row * rowStep);
    let prev = 0;
    let pr = 0,
      pg = 0,
      pb = 0;
    for (let x = bbox.left; x < bbox.left + bbox.width; x++) {
      const o = (y * imageWidth + x) * 4;
      const r = data[o]!,
        g = data[o + 1]!,
        b = data[o + 2]!;
      const key = bucket(r, g, b);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (x > bbox.left) {
        if (key !== prev) transitions++;
        const jump = Math.max(Math.abs(r - pr), Math.abs(g - pg), Math.abs(b - pb));
        if (jump > 48) bigJumps++;
      }
      prev = key;
      pr = r;
      pg = g;
      pb = b;
    }
  }
  const dominantShare = Math.max(...counts.values()) / samples;
  const distinctColors = counts.size;
  const transitionDensity = transitions / pairs;
  // The load-bearing discriminator, calibrated on real renders: text is
  // hard ink↔background edges (big-jump density 0.13-0.52 measured on
  // clean AND jpeg-degraded text), while photos/gradients change color
  // in small steps (0-0.005 measured) — a quantized-bucket transition
  // count can NOT separate them (a smooth gradient transitions every
  // few pixels too), the JUMP SIZE can.
  const bigJumpDensity = bigJumps / pairs;
  if (bigJumpDensity >= 0.08) {
    return { kind: "text", confident: bigJumpDensity >= 0.13 };
  }

  // A truly solid block transitions only at antialiased borders. The
  // big-jump exclusion keeps a sparse text line inside a roomy bbox
  // (background-dominant but full of hard edges) out of "solid", and
  // the tight confident bar keeps labeled buttons out of the gate's
  // reach.
  if (dominantShare >= 0.85) {
    // Skipped rows can hide an entire label. A sampled solid must still pair
    // with the same component when a small shift exposes that ink.
    return { kind: "solid", confident: rows === bbox.height && dominantShare >= 0.92 && transitionDensity < 0.02 };
  }
  if (dominantShare < 0.5 && distinctColors >= 24) {
    return { kind: "image", confident: dominantShare < 0.4 && distinctColors >= 40 };
  }
  return { kind: "mixed", confident: false };
}

/**
 * Pairing gate: forbid only confident solid↔(text|image) pairs.
 * Hairline identity is enforced geometrically by the caller (both
 * sides classify hairline by the same rule, so it is equivalent).
 */
export function kindsCanPair(a?: ComponentKindInfo, b?: ComponentKindInfo): boolean {
  if (!a || !b || !a.confident || !b.confident) return true;
  const pair = new Set([a.kind, b.kind]);
  if (pair.has("solid") && (pair.has("text") || pair.has("image"))) return false;
  return true;
}

export function kindLabel(info?: ComponentKindInfo): string {
  if (!info || info.kind === "mixed") return "";
  return `[${info.kind}]`;
}
