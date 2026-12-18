/**
 * Severity by persistence: a defect judged at several instants of a page's motion is tiered by
 * how long it holds, not by having appeared once.
 *
 * A layout judge run in the middle of a transition sees states no user dwells on — a card
 * crossing its neighbour for one frame of a slide-in. Reporting every such instant at full
 * severity makes per-instant judging unusable; reporting none hides the defect a user does
 * see, a label sitting under a panel for half a second. HyperFrames tiers the same way
 * (`applyPersistenceTier`, heygen-com/hyperframes `packages/cli/src/utils/layoutAudit.ts`):
 * one sample is a glimpse, consecutive samples are a state.
 *
 * Pure: samples in, tiered rows out. The caller chooses the instants and the key.
 */
import { thinEvenly } from "./frames.ts";

export interface PersistenceSample<F> {
  /** The instant judged, in ms of page time. */
  atMs: number;
  /** Findings at this instant, each with the key that identifies "the same defect" across instants. */
  findings: readonly { key: string; finding: F }[];
}

export type PersistenceTier = "held" | "transient";

export interface PersistenceRow<F> {
  key: string;
  /** The finding as first seen. */
  finding: F;
  tier: PersistenceTier;
  /** Every instant it was seen at, in sample order. */
  seenAtMs: number[];
  /** The longest run by sample count in the reported tier. Ties keep the first run. */
  run: { fromMs: number; toMs: number; samples: number };
}

/**
 * Tier every finding the samples hold, except the ones in `atRest` (already reported by the
 * judge run on the settled page, so the timeline would only repeat them).
 *
 * `held`: present at `minHeldSamples` (default 2) or more CONSECUTIVE instants spanning at
 * least `minHeldMs` (default 200) — a state the page sits in. `transient`: never held that
 * long — a glimpse, reported without weight. Consecutive is by sample index, so the instants a
 * caller picks set the time resolution; a defect seen at the first and last instant but not
 * between is two glimpses, not a state.
 *
 * Both bounds, because either alone was wrong on real pages: instants picked from animation
 * boundaries bunch up (a 120ms end and a 125ms start), and two samples 10ms apart made a
 * solitaire card crossing its neighbour during the deal read as "held". 200ms is about where
 * a state stops being a flicker; HyperFrames' two-samples-on-its-grid comes to ~500ms.
 */
export function tierByPersistence<F>(
  samples: readonly PersistenceSample<F>[],
  atRest: ReadonlySet<string> = new Set(),
  options: { minHeldSamples?: number; minHeldMs?: number } = {},
): PersistenceRow<F>[] {
  const minHeld = Math.max(1, options.minHeldSamples ?? 2);
  const minHeldMs = Math.max(0, options.minHeldMs ?? 200);
  const byKey = new Map<string, { finding: F; indices: number[] }>();
  samples.forEach((sample, index) => {
    const seenHere = new Set<string>();
    for (const { key, finding } of sample.findings) {
      if (atRest.has(key) || seenHere.has(key)) continue;
      seenHere.add(key);
      const entry = byKey.get(key);
      if (entry) entry.indices.push(index);
      else byKey.set(key, { finding, indices: [index] });
    }
  });
  const rows: PersistenceRow<F>[] = [];
  for (const [key, { finding, indices }] of byKey) {
    const seenAtMs = indices.map((i) => samples[i]!.atMs);
    let tier: PersistenceTier = "transient";
    let run: PersistenceRow<F>["run"] | undefined;
    let start = 0;
    for (const [end, index] of indices.entries()) {
      if (indices[end + 1] === index + 1) continue;
      const fromMs = seenAtMs[start]!;
      const toMs = seenAtMs[end]!;
      const count = end - start + 1;
      start = end + 1;

      // Uneven sampling can put more samples in a brief burst than in a sustained defect.
      const candidate: PersistenceTier = count >= minHeld && toMs - fromMs >= minHeldMs ? "held" : "transient";
      if (!run || (candidate === tier ? count > run.samples : candidate === "held")) {
        tier = candidate;
        run = { fromMs, toMs, samples: count };
      }
    }
    rows.push({ key, finding, tier, seenAtMs, run: run! });
  }
  return rows.sort((a, b) => a.run.fromMs - b.run.fromMs || a.key.localeCompare(b.key));
}

/**
 * The instants to judge a page's motion at when the caller names none: each finite
 * animation's start, middle and end on the page timeline, plus 0, deduplicated and capped.
 * Start and end because that is where a transition's extreme states sit; the middle because
 * two elements crossing each other overlap there and nowhere else.
 */
export function timelineInstants(
  animations: readonly { startMs: number; durationMs: number; iterations: number | null }[],
  options: { maxInstants?: number; capMs?: number } = {},
): number[] {
  const cap = options.capMs ?? 5000;
  const max = Math.max(2, options.maxInstants ?? 12);
  const set = new Set<number>([0]);
  for (const a of animations) {
    const span = a.durationMs * (a.iterations === null ? 1 : Math.min(a.iterations, 3));
    if (span <= 0) continue;
    const end = a.startMs + Math.max(0, span - 1);
    for (const t of [a.startMs, a.startMs + span / 2, end]) {
      if (t >= 0 && t <= cap) set.add(Math.round(t));
    }
  }
  // Evenly thinned, keeping both ends: the first and last instants are the motion's bounds.
  return thinEvenly(
    [...set].sort((a, b) => a - b),
    max,
  );
}
