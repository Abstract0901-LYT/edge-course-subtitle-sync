import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        "ai-subtitle-tasks": resolve(process.cwd(), "ai-subtitle-tasks.html"),
        "translator-lab": resolve(process.cwd(), "translator-lab.html"),
        popup: resolve(process.cwd(), "popup.html"),
        offscreen: resolve(process.cwd(), "offscreen.html"),
        background: resolve(process.cwd(), "src/extension-background.js")
      },
      output: {
        entryFileNames(chunkInfo) {
          return chunkInfo.name === "background"
            ? "background.js"
            : "assets/[name]-[hash].js";
        },
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]"
      }
    }
  },
  optimizeDeps: {
    exclude: ["@huggingface/transformers"]
  },
  worker: {
    format: "es"
  }
});
