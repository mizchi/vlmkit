import { defineConfig } from "vite-plus";
import scope from "./tsconfig.mutation.json" with { type: "json" };

// Keep the coverage pass browser-free, even on a cold cache.
export default defineConfig({
  test: {
    include: [
      ...scope.include.map((file) => file.replace(/\.ts$/, ".test.ts")),
      // Exercise colour validation and contrast through the public scene input as well.
      "packages/vlmkit-judge/src/scene.test.ts",
    ],
  },
});
