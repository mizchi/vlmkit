export type WcagTouchLevel = "AAA" | "AA";

const finite = (value: number) => (Number.isFinite(value) ? value : 0);

/** One target as the policy reads it. `display` and `inSentence` feed the Inline exception. */
export interface TouchPolicyTarget {
  rect: { x: number; y: number; width: number; height: number };
  display: string;
  inSentence: boolean;
}

export interface TouchPolicyVerdict {
  targetPosition: number;
  minSide: number;
  undersized: boolean;
  /** `""`, `"inline"` or `"spacing"` — the criterion's own exception, when one applies. */
  exception: string;
  clustered: boolean;
}

export interface TouchPolicyResult {
  required: number;
  verdicts: TouchPolicyVerdict[];
}

/**
 * The whole page's touch verdicts in ONE boundary crossing.
 *
 * Replaces a per-pair `touchTargetInCluster` loop, which was O(n²) crossings and memoized
 * O(n²) cache entries for a page of n targets — 400 targets is the sampler's cap, so
 * 160,000 of each. The spacing exception needs every target's geometry anyway, so passing
 * the page once is both faster and the only shape in which the exception is expressible.
 */
export type TouchPolicy = (level: WcagTouchLevel, targets: readonly TouchPolicyTarget[]) => TouchPolicyResult;

export function runTouchPolicy(
  level: WcagTouchLevel,
  targets: readonly TouchPolicyTarget[],
  call: <T>(command: string, payload: unknown) => T,
): TouchPolicyResult {
  // `cache: false` equivalent — this payload is the whole page and memoizing it would
  // retain every page ever measured in a long-lived process.
  const out = call<{
    required: number;
    verdicts: {
      target_position: number;
      min_side: number;
      undersized: boolean;
      exception: string;
      clustered: boolean;
    }[];
  }>("touch-policy", {
    level,
    targets: targets.map((t) => ({
      rect: {
        x: finite(t.rect.x),
        y: finite(t.rect.y),
        width: finite(t.rect.width),
        height: finite(t.rect.height),
      },
      display: t.display,
      in_sentence: t.inSentence,
    })),
  });
  return {
    required: out.required,
    verdicts: out.verdicts.map((v) => ({
      targetPosition: v.target_position,
      minSide: v.min_side,
      undersized: v.undersized,
      exception: v.exception,
      clustered: v.clustered,
    })),
  };
}
