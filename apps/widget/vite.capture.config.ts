import { resolve } from "node:path";
import { defineConfig } from "vite";

// The screenshot renderer, a second self-contained file next to sdk.js (TDR-0256). Vite
// builds one IIFE per config, so this runs after the main build and keeps its output.
export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, "src/capture-engine.ts"),
      name: "BacklineCapture",
      fileName: () => "capture.js",
      formats: ["iife"],
    },
    minify: true,
    emptyOutDir: false,
  },
});
