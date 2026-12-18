import assert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import { evaluationFailures, snapshotFailures } from "./policy.ts";

describe("snapshotFailures", () => {
  const home = { label: "home", viewport: "desktop", isNew: false };
  const baseline = { ...home, isNew: true };
  const changed = { ...home, viewport: "mobile", diffRatio: 0.025 };

  it("only reports the enabled policies", () => {
    assert.deepEqual(snapshotFailures([baseline, changed], {}), []);
    assert.deepEqual(snapshotFailures([baseline, changed], { failOnDiff: true }), [{ kind: "diff" }]);
  });

  it("does not treat new baselines or missing measurements as a difference", () => {
    const results = [baseline, home, { ...home, diffRatio: 0 }];
    assert.deepEqual(snapshotFailures(results, { failOnDiff: true, maxDiffRatio: 0 }), []);
  });

  it("accepts the exact limit and identifies the first existing viewport above it", () => {
    const atLimit = { ...home, diffRatio: 0.01 };
    const options = { failOnNewBaseline: true, maxDiffRatio: 0.01 };
    assert.deepEqual(snapshotFailures([atLimit], options), []);
    const results = [baseline, atLimit, changed, { ...home, label: "about", diffRatio: 0.1 }];
    assert.deepEqual(snapshotFailures(results, { ...options, failOnDiff: true }), [
      { kind: "new-baseline" },
      { kind: "diff" },
      { kind: "ratio", label: "home", viewport: "mobile", ratio: 0.025 },
    ]);
  });
});

describe("evaluationFailures", () => {
  const rates = { successRate: 0.6, improvementRate: 0.8 };

  it("allows equality and leaves unspecified rates unconstrained", () => {
    assert.deepEqual(evaluationFailures(rates, { minSuccessRate: 0.6, minImprovementRate: 0.8 }), []);
    assert.deepEqual(evaluationFailures(rates, { minImprovementRate: 0.7 }), []);
  });

  it("reports both missed thresholds with their own measurements", () => {
    assert.deepEqual(evaluationFailures(rates, { minSuccessRate: 0.75, minImprovementRate: 0.9 }), [
      { kind: "success", actual: 0.6, minimum: 0.75 },
      { kind: "improvement", actual: 0.8, minimum: 0.9 },
    ]);
  });
});
