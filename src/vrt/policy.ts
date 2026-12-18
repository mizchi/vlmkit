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

// Each report defines what an empty sample means. Compare only the rates it computed.
export function evaluationExitStatus(
  rates: EvaluationRates,
  thresholds: EvaluationThresholds,
): { exitCode: number; reasons: string[] } {
  const reasons: string[] = [];
  const percent = (rate: number) => `${(rate * 100).toFixed(1)}%`;
  function check(name: string, actual: number, minimum?: number) {
    if (minimum !== undefined && actual < minimum) {
      reasons.push(`${name} rate ${percent(actual)} is below ${percent(minimum)}`);
    }
  }
  check("Success", rates.successRate, thresholds.minSuccessRate);
  check("Improvement", rates.improvementRate, thresholds.minImprovementRate);
  return { exitCode: reasons.length ? 1 : 0, reasons };
}
