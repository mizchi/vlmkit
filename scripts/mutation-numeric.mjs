import { numericMutations } from "@mizchi/mutator";

// Exercise both sides of thresholds in the pure judges, including fractional inputs.
export default numericMutations({
  rounding: true,
  constants: [
    { from: 0.03928, to: [0.04045] }, // sRGB transfer curve
    { from: 18.66, to: [18, 18.67] }, // large bold text in CSS pixels
    { from: 0.5, to: [0.49, 0.51] }, // carousel width fraction
    { from: 200, to: [199, 201] }, // minimum time a finding must persist, in ms
  ],
});
