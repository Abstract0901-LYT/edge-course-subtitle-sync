import { resolve } from "node:path";
import { defineConfig } from "vite";

const root = process.cwd();

// 内容脚本必须是经典脚本，不能是模块，因此它由 `--mode content` 单独构建成
// 一个 IIFE 包；这样它才能和后台、弹窗共用 src/ 下的模块。
const contentScriptConfig = {
  base: "./",
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: false,
    rollupOptions: {
      input: resolve(root, "src/content.js"),
      output: {
        format: "iife",
        entryFileNames: "content.js",
        inlineDynamicImports: true
      }
    }
  }
};

const extensionPagesConfig = {
  base: "./",
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        "ai-subtitle-tasks": resolve(root, "ai-subtitle-tasks.html"),
        popup: resolve(root, "popup.html"),
        offscreen: resolve(root, "offscreen.html"),
        background: resolve(root, "src/extension-background.js")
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
};

export default defineConfig(({ mode }) =>
  mode === "content" ? contentScriptConfig : extensionPagesConfig
);
