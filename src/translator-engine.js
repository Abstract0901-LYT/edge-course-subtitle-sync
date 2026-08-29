import { env, pipeline } from "@huggingface/transformers";
import ortWasmModuleUrl from "../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs?url";
import ortWasmBinaryUrl from "../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm?url";

const MODEL_ID = "onnx-community/opus-mt-en-zh";

env.allowLocalModels = false;
env.allowRemoteModels = true;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: ortWasmModuleUrl,
  wasm: ortWasmBinaryUrl
};

let translatorPromise = null;
let modelReady = false;
let sawNetworkDownload = false;

function trackDownload(info) {
  const status = String(info?.status || "");
  const loaded = Number(info?.loaded);

  if (status === "download" || (Number.isFinite(loaded) && loaded > 0)) {
    sawNetworkDownload = true;
  }
}

export async function getTranslator(progressCallback) {
  if (!translatorPromise) {
    sawNetworkDownload = false;
    translatorPromise = pipeline("translation", MODEL_ID, {
      device: "wasm",
      dtype: "q8",
      progress_callback(info) {
        trackDownload(info);
        progressCallback?.(info);
      }
    }).then((translator) => {
      modelReady = true;
      return translator;
    }).catch((error) => {
      translatorPromise = null;
      modelReady = false;
      throw error;
    });
  }

  return translatorPromise;
}

export async function initializeTranslator(progressCallback) {
  const wasReady = modelReady;
  await getTranslator(progressCallback);
  return {
    fromCache: wasReady || !sawNetworkDownload
  };
}

export async function translateText(text, progressCallback) {
  const translator = await getTranslator(progressCallback);
  const startedAt = performance.now();
  const output = await translator(text, {
    max_new_tokens: 160,
    do_sample: false
  });
  const translation = output?.[0]?.translation_text?.trim();

  if (!translation) {
    throw new Error("模型没有返回翻译文本");
  }

  return {
    translation,
    elapsedMs: Math.round(performance.now() - startedAt)
  };
}
