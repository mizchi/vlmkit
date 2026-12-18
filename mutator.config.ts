import { defineConfig } from "@mizchi/mutator";
import scope from "./tsconfig.mutation.json" with { type: "json" };

export default defineConfig({
  include: scope.include,
  includeTestChanges: true,
  failOnSurvived: true,
  vitestConfig: "vitest.mutation.config.ts",
  typecheckTsconfig: "tsconfig.mutation.json",
  plugins: ["./scripts/mutation-numeric.mjs", "./scripts/mutation-options.mjs"],
  maxWorkers: 4,
  skipHangs: true,
});
