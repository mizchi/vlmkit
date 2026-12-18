import { numericMutations } from "@mizchi/mutator";

// Exercise both sides of thresholds in the pure calculations, including fractional inputs.
export default numericMutations({
  rounding: true,
  constants: [
    { from: 0.03928, to: [0.04045] }, // sRGB transfer curve
    { from: 18.66, to: [18, 18.67] }, // large bold text in CSS pixels
    { from: 24, to: [23, 25] }, // large regular text and minimum image colour count
    { from: 700, to: [699, 701] }, // minimum bold weight
    { from: 400, to: [700] }, // default font weight
    { from: 0.5, to: [0.49, 0.51] }, // carousel width, edge imbalance and dominant colour share
    { from: 0.4, to: [0.39, 0.41] }, // blur ratio and confident image colour share
    { from: 0.85, to: [0.84, 0.86] }, // solid background share
    { from: 0.92, to: [0.91, 0.93] }, // confident solid background share
    { from: 0.02, to: [0.01, 0.03] }, // solid transition density
    { from: 0.08, to: [0.07, 0.09] }, // text edge density
    { from: 0.13, to: [0.12, 0.14] }, // confident text edge density
    { from: 40, to: [39, 41] }, // confident image colour count
    { from: 48, to: [47, 49] }, // minimum channel change for a hard edge
    { from: 200, to: [199, 201] }, // minimum time a finding must persist, in ms
    { from: 5000, to: [4999, 5001] }, // timeline horizon, in ms
    { from: 12, to: [11, 13] }, // timeline sample limit and palette matching radius
    { from: 0.005, to: [0.004, 0.006] }, // minimum reported palette share
    { from: 30, to: [29, 31] }, // minimum spread difference between viewport profiles
    { from: 1000, to: [999, 1001] }, // normalized zoom coordinates
    { from: 1568, to: [1567, 1569] }, // default image edge limit
    { from: 1_150_000, to: [1_149_999, 1_150_001] }, // default image area limit
  ],
});
