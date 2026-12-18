import {
  evaluationFailures,
  snapshotFailures,
  type EvaluationRates,
  type EvaluationThresholds,
  type SnapshotFailureOptions,
  type SnapshotSummaryEntry,
} from "../vrt/policy.ts";

export interface ReportExitStatus {
  exitCode: number;
  reasons: string[];
}

export function reportExitStatus(reasons: string[]): ReportExitStatus {
  return { exitCode: reasons.length ? 1 : 0, reasons };
}

export function evaluationExitStatus(rates: EvaluationRates, thresholds: EvaluationThresholds): ReportExitStatus {
  const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
  const reasons = evaluationFailures(rates, thresholds).map(({ kind, actual, minimum }) => {
    const name = kind === "success" ? "Success" : "Improvement";
    return `${name} rate ${percent(actual)} is below ${percent(minimum)}`;
  });
  return reportExitStatus(reasons);
}

export function determineSnapshotExitCode(
  results: readonly SnapshotSummaryEntry[],
  options: SnapshotFailureOptions,
): ReportExitStatus {
  const reasons = snapshotFailures(results, options).map((failure) => {
    switch (failure.kind) {
      case "new-baseline":
        return "New baseline detected while --fail-on-new-baseline is enabled";
      case "diff":
        return "Diff detected while --fail-on-diff is enabled";
      case "ratio":
        return `Max diff ratio exceeded: ${failure.label} ${failure.viewport} is ${(failure.ratio * 100).toFixed(2)}%`;
    }
  });

  return reportExitStatus(reasons);
}
