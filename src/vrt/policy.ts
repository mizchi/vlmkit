export interface SnapshotFailureOptions {
  failOnDiff?: boolean;
  failOnNewBaseline?: boolean;
  maxDiffRatio?: number;
}

export interface SnapshotSummaryEntry {
  label: string;
  viewport: string;
  isNew: boolean;
  diffRatio?: number;
}

export type SnapshotFailure =
  | { kind: "new-baseline" }
  | { kind: "diff" }
  | { kind: "ratio"; label: string; viewport: string; ratio: number };

export function snapshotFailures(
  results: readonly SnapshotSummaryEntry[],
  { failOnNewBaseline, failOnDiff, maxDiffRatio }: SnapshotFailureOptions,
): SnapshotFailure[] {
  const failures: SnapshotFailure[] = [];
  if (failOnNewBaseline && results.some((r) => r.isNew)) {
    failures.push({ kind: "new-baseline" });
  }
  if (failOnDiff && results.some((r) => !r.isNew && (r.diffRatio ?? 0) > 0)) {
    failures.push({ kind: "diff" });
  }
  if (maxDiffRatio !== undefined) {
    const exceeded = results.find((r) => !r.isNew && (r.diffRatio ?? 0) > maxDiffRatio);
    if (exceeded) {
      failures.push({
        kind: "ratio",
        label: exceeded.label,
        viewport: exceeded.viewport,
        ratio: exceeded.diffRatio ?? 0,
      });
    }
  }
  return failures;
}

export interface EvaluationRates {
  successRate: number;
  improvementRate: number;
}

export interface EvaluationThresholds {
  minSuccessRate?: number;
  minImprovementRate?: number;
}

export interface EvaluationFailure {
  kind: "success" | "improvement";
  actual: number;
  minimum: number;
}

// Each report defines what an empty sample means. Compare only the rates it computed.
export function evaluationFailures(
  { successRate, improvementRate }: EvaluationRates,
  { minSuccessRate, minImprovementRate }: EvaluationThresholds,
): EvaluationFailure[] {
  const failures: EvaluationFailure[] = [];
  if (minSuccessRate !== undefined && successRate < minSuccessRate) {
    failures.push({ kind: "success", actual: successRate, minimum: minSuccessRate });
  }
  if (minImprovementRate !== undefined && improvementRate < minImprovementRate) {
    failures.push({ kind: "improvement", actual: improvementRate, minimum: minImprovementRate });
  }
  return failures;
}
