"use strict";

const worker = new Worker(new URL("./translator-worker.js", import.meta.url), {
  type: "module"
});

let nextRequestId = 1;
const pendingRequests = new Map();
let runtimeStatus = {
  state: "idle",
  message: "模型尚未启动，将在出现第一条字幕时自动准备。",
  progress: 0,
  file: "",
  lastElapsedMs: null,
  updatedAt: Date.now()
};

function updateRuntimeStatus(changes) {
  runtimeStatus = {
    ...runtimeStatus,
    ...changes,
    updatedAt: Date.now()
  };
}

function serializeError(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function callWorker(type, payload = {}) {
  const id = nextRequestId++;

  return new Promise((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    worker.postMessage({ id, type, ...payload });
  });
}

worker.addEventListener("message", (event) => {
  const message = event.data ?? {};
  if (message.type === "progress") {
    updateRuntimeStatus({
      state: "preparing",
      message: message.message || "正在准备本地翻译模型……",
      progress: Number.isFinite(message.progress) ? message.progress : 0,
      file: message.file || ""
    });
    return;
  }

  const request = pendingRequests.get(message.id);
  if (!request) {
    return;
  }

  pendingRequests.delete(message.id);
  if (message.type === "error") {
    updateRuntimeStatus({
      state: "error",
      message: message.error || "本地翻译模型发生错误。",
      file: ""
    });
    request.reject(new Error(message.error || "未知的模型错误"));
    return;
  }

  if (message.type === "translation") {
    updateRuntimeStatus({
      state: "ready",
      message: "本地翻译模型已就绪。",
      progress: 100,
      file: "",
      lastElapsedMs: Number.isFinite(message.elapsedMs) ? message.elapsedMs : null
    });
  }

  request.resolve(message);
});

worker.addEventListener("error", (event) => {
  const error = new Error(event.message || "本地翻译 Worker 无法启动");
  updateRuntimeStatus({
    state: "error",
    message: error.message,
    file: ""
  });
  for (const request of pendingRequests.values()) {
    request.reject(error);
  }
  pendingRequests.clear();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen") {
    return false;
  }

  if (message?.type === "ECST_OFFSCREEN_GET_STATUS") {
    sendResponse({ ok: true, status: runtimeStatus });
    return false;
  }

  if (message?.type !== "ECST_OFFSCREEN_TRANSLATE") {
    return false;
  }

  updateRuntimeStatus({
    state: runtimeStatus.state === "ready" ? "translating" : "preparing",
    message: runtimeStatus.state === "ready"
      ? "正在翻译当前字幕……"
      : "正在准备本地翻译模型，首次使用可能需要一些时间……",
    file: ""
  });

  void callWorker("translate", { text: message.text }).then((result) => {
    sendResponse({
      ok: true,
      translation: result.translation,
      elapsedMs: result.elapsedMs
    });
  }).catch((error) => {
    sendResponse({ ok: false, error: serializeError(error) });
  });

  return true;
});
