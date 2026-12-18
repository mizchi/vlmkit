import assert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import { buildGeometryProfiles } from "./component-geometry.ts";
import type { MatchedBbox } from "./component-bbox.ts";

function mb(over: Partial<MatchedBbox>): MatchedBbox {
  return {
    rank: 0,
    baseline: { top: 0, left: 0, width: 100, height: 100, area: 10000, fillColor: "rgb(255,255,255)" },
    variant: { top: 0, left: 0, width: 100, height: 100, area: 10000, fillColor: "rgb(255,255,255)" },
    deltaTop: 0,
    deltaLeft: 0,
    deltaWidth: 0,
    deltaHeight: 0,
    iou: 1,
    ...over,
  };
}

describe("buildGeometryProfiles", () => {
  it("never calls identical spreads a mismatch, even at zero tolerance", () => {
    const [profile] = buildGeometryProfiles([{ viewport: "mobile", matches: [mb({})] }], { minSpreadDelta: 0 });
    assert.equal(profile!.responsiveMismatch, undefined);
  });

  it("ignores a 29px difference by default but lets the caller lower the threshold", () => {
    const base = mb({});
    const captures = [
      { viewport: "mobile", matches: [base] },
      { viewport: "desktop", matches: [mb({ baseline: { ...base.baseline, width: 129 } })] },
    ];
    assert.equal(buildGeometryProfiles(captures)[0]!.responsiveMismatch, undefined);
    assert.equal(buildGeometryProfiles(captures, { minSpreadDelta: 0 })[0]!.responsiveMismatch?.axis, "width");
    assert.equal(buildGeometryProfiles(captures, { minSpreadDelta: 29 })[0]!.responsiveMismatch?.axis, "width");
  });

  it("uses the largest spread difference, preferring width on a tie at the cutoff", () => {
    const base = mb({});
    const resized = (rank: number, width: number) =>
      mb({
        rank,
        baseline: { ...base.baseline, width, height: 110 },
        variant: { ...base.variant, width: 110, height: 140 },
      });
    const captures = [
      { viewport: "desktop", matches: [resized(1, 120), resized(0, 140)] },
      { viewport: "mobile", matches: [mb({ rank: 1 }), base] },
    ];
    const profiles = buildGeometryProfiles(captures);
    assert.deepEqual(
      profiles.map((p) => p.rank),
      [0, 1],
    );
    const width = profiles[0]!.responsiveMismatch!;
    assert.equal(width.axis, "width");
    assert.equal(width.baselineSpread, 40);
    assert.equal(width.variantSpread, 10);
    assert.match(width.interpretation, /baseline component width varies by 40px.*variant only by 10px/);
    const height = profiles[1]!.responsiveMismatch!;
    assert.equal(height.axis, "height");
    assert.equal(height.baselineSpread, 10);
    assert.equal(height.variantSpread, 40);
    assert.match(height.interpretation, /variant component height varies by 40px.*baseline only by 10px/);
    assert.equal(buildGeometryProfiles(captures, { minSpreadDelta: 31 })[1]!.responsiveMismatch, undefined);
  });

  it("flags responsive-width mismatch (baseline shrinks, variant doesn't)", () => {
    const perVp = [
      {
        viewport: "mobile",
        matches: [
          mb({
            rank: 0,
            baseline: { top: 0, left: 0, width: 343, height: 500, area: 0, fillColor: "" },
            variant: { top: 0, left: 0, width: 343, height: 500, area: 0, fillColor: "" },
          }),
        ],
      },
      {
        viewport: "desktop",
        matches: [
          mb({
            rank: 0,
            baseline: { top: 0, left: 0, width: 1180, height: 500, area: 0, fillColor: "" },
            variant: { top: 0, left: 0, width: 343, height: 500, area: 0, fillColor: "" },
          }),
        ],
      },
    ];
    const profiles = buildGeometryProfiles(perVp);
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0]!.baselineSpread.width, 1180 - 343);
    assert.equal(profiles[0]!.variantSpread.width, 0);
    assert.ok(profiles[0]!.responsiveMismatch);
    assert.equal(profiles[0]!.responsiveMismatch!.axis, "width");
    assert.match(profiles[0]!.responsiveMismatch!.interpretation, /variant likely missing/);
  });

  it("flags variant over-flex when its spread exceeds baseline's", () => {
    const perVp = [
      {
        viewport: "mobile",
        matches: [
          mb({
            baseline: { top: 0, left: 0, width: 360, height: 500, area: 0, fillColor: "" },
            variant: { top: 0, left: 0, width: 343, height: 500, area: 0, fillColor: "" },
          }),
        ],
      },
      {
        viewport: "desktop",
        matches: [
          mb({
            baseline: { top: 0, left: 0, width: 360, height: 500, area: 0, fillColor: "" },
            variant: { top: 0, left: 0, width: 1100, height: 500, area: 0, fillColor: "" },
          }),
        ],
      },
    ];
    const profiles = buildGeometryProfiles(perVp);
    assert.ok(profiles[0]!.responsiveMismatch);
    assert.match(profiles[0]!.responsiveMismatch!.interpretation, /over-flexing/);
  });

  it("does not flag when both spreads agree", () => {
    const perVp = [
      {
        viewport: "mobile",
        matches: [
          mb({
            baseline: { top: 0, left: 0, width: 343, height: 500, area: 0, fillColor: "" },
            variant: { top: 0, left: 0, width: 340, height: 500, area: 0, fillColor: "" },
          }),
        ],
      },
      {
        viewport: "desktop",
        matches: [
          mb({
            baseline: { top: 0, left: 0, width: 1180, height: 500, area: 0, fillColor: "" },
            variant: { top: 0, left: 0, width: 1175, height: 500, area: 0, fillColor: "" },
          }),
        ],
      },
    ];
    const profiles = buildGeometryProfiles(perVp);
    assert.equal(profiles[0]!.responsiveMismatch, undefined);
  });

  it("returns empty array on empty input", () => {
    assert.deepEqual(buildGeometryProfiles([]), []);
  });

  it("groups multi-rank matches separately", () => {
    const perVp = [
      {
        viewport: "mobile",
        matches: [
          mb({
            rank: 0,
            baseline: { top: 0, left: 0, width: 343, height: 500, area: 0, fillColor: "" },
            variant: { top: 0, left: 0, width: 343, height: 500, area: 0, fillColor: "" },
          }),
          mb({
            rank: 1,
            baseline: { top: 600, left: 0, width: 200, height: 40, area: 0, fillColor: "" },
            variant: { top: 600, left: 0, width: 200, height: 40, area: 0, fillColor: "" },
          }),
        ],
      },
    ];
    const profiles = buildGeometryProfiles(perVp);
    assert.equal(profiles.length, 2);
    assert.equal(profiles[0]!.rank, 0);
    assert.equal(profiles[1]!.rank, 1);
  });
});
