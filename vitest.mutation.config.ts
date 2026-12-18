import { defineConfig } from "vite-plus";
import scope from "./tsconfig.mutation.json" with { type: "json" };

// Run only the pure unit tests paired with the selected modules, even on a cold cache.
export default defineConfig({
  test: {
    include: scope.include.map((file) => file.replace(/\.ts$/, ".test.ts")),
  },
});
