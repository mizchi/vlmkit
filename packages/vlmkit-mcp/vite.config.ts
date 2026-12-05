import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  resolve: {
    // Veriss imports this css-tree subpath directly. Bundle the browser data
    // module so Workers do not have to resolve Node require() calls to JSON.
    alias: { "css-tree/definition-syntax-data": "css-tree/dist/data" },
  },
});
