/** Thin TS wrapper over the MoonBit focus-order policy. */
import { callMarkupCoreJson } from "./markup-core-runtime.ts";
import { runFocusOrderPolicy, type FocusOrderClassifier } from "./focus-order-policy.ts";

export type { FocusOrderTransition } from "./focus-order-policy.ts";

export const classifyFocusOrderStep: FocusOrderClassifier = (input) => runFocusOrderPolicy(input, callMarkupCoreJson);
