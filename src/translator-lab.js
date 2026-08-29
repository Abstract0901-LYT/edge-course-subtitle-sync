"use strict";

const initializeButton = document.querySelector("#initialize-button");
const translateButton = document.querySelector("#translate-button");
const sourceText = document.querySelector("#source-text");
const translationOutput = document.querySelector("#translation-output");
const modelState = document.querySelector("#model-state");
const statusMessage = document.querySelector("#status-message");
const progressBar = document.querySelector("#progress-bar");
const progressText = document.querySelector("#progress-text");
const progressFile = document.querySelector("#progress-file");
const timingText = document.querySelector("#timing-text");
const sourceFileWarning = document.querySelector("#source-file-warning");
const diagnosticsLog = document.querySelector("#diagnostics-log");
const isExtensionPage = location.protocol === "chrome-extension:" || location.protocol === "extension:";

if (isExtensionPage) {
  sourceFileWarning?.remove();
} else {
  initializeButton.disabled = true;
  statusMessage.textContent = "当前是本地源文件页面。请通过 Edge 扩展图标或扩展选项打开构建后的实验页。";
  setModelState("error", "打开方式不正确");
}

const worker = new Worker(new URL("./translator-worker.js", import.meta.url), {
  type: "module"
});

let nextRequestId = 1;
const pendingRequests = new Map();
let initializationInProgress = false;

function appendDiagnostic(message) {
  const timestamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const previous = diagnosticsLog.textContent === "等待模型操作……"
    ? ""
    : `${diagnosticsLog.textContent}\n`;
  diagnosticsLog.textContent = `${previous}[${timestamp}] ${message}`;
}

function setModelState(state, label) {
  modelState.dataset.state = state;
  modelState.textContent = label;
}

function setProgress(percent, file = "") {
  const safePercent = Number.isFinite(percent)
    ? Math.max(0, Math.min(100, percent))
    : 0;

  progressBar.style.width = `${safePercent}%`;
  progressText.textContent = `${Math.round(safePercent)}%`;
  progressFile.textContent = file ? `正在处理：${file}` : "";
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
    if (!initializationInProgress) {
      return;
    }

    setModelState("loading", "正在准备");
    statusMessage.textContent = message.message || "正在下载或读取本地模型文件……";
    setProgress(message.progress, message.file);
    appendDiagnostic(`${message.message || "模型进度更新"}${message.file ? ` (${message.file})` : ""}`);
    return;
  }

  const request = pendingRequests.get(message.id);
  if (!request) {
    return;
  }

  pendingRequests.delete(message.id);

  if (message.type === "error") {
    request.reject(new Error(message.error || "未知的模型错误"));
    return;
  }

  request.resolve(message);
});

worker.addEventListener("error", (event) => {
  initializationInProgress = false;
  setModelState("error", "工作线程错误");
  statusMessage.textContent = event.message || "翻译工作线程无法启动。";
  appendDiagnostic(`工作线程错误：${event.message || "未知错误"}`);
  initializeButton.disabled = false;
  initializeButton.textContent = "重新尝试";
});

initializeButton.addEventListener("click", async () => {
  if (!isExtensionPage) {
    return;
  }

  initializeButton.disabled = true;
  translateButton.disabled = true;
  initializationInProgress = true;
  setModelState("loading", "正在准备");
  statusMessage.textContent = "正在连接模型仓库并检查浏览器缓存……";
  setProgress(0);
  appendDiagnostic("开始初始化 OPUS-MT 英中模型");

  try {
    const result = await callWorker("initialize");
    initializationInProgress = false;
    setProgress(100);
    setModelState("ready", "可以使用");
    statusMessage.textContent = result.fromCache
      ? "模型已从本地缓存恢复，可以开始翻译。"
      : "模型已经下载并初始化，可以开始翻译。";
    initializeButton.textContent = "模型已准备完成";
    translateButton.disabled = false;
    appendDiagnostic(result.fromCache ? "初始化成功：使用本地缓存" : "初始化成功：模型已下载");
  } catch (error) {
    initializationInProgress = false;
    setModelState("error", "初始化失败");
    statusMessage.textContent = `模型初始化失败：${error.message}`;
    progressText.textContent = "失败";
    progressFile.textContent = "请展开页面底部的诊断信息";
    initializeButton.disabled = false;
    initializeButton.textContent = "重新尝试";
    appendDiagnostic(`初始化失败：${error.message}`);
  }
});

translateButton.addEventListener("click", async () => {
  const text = sourceText.value.trim();
  if (!text) {
    translationOutput.textContent = "请先输入英文字幕。";
    return;
  }

  translateButton.disabled = true;
  translationOutput.textContent = "正在本地翻译……";
  timingText.textContent = "";

  try {
    const result = await callWorker("translate", { text });
    translationOutput.textContent = result.translation;
    timingText.textContent = `耗时 ${result.elapsedMs} ms`;
    appendDiagnostic(`翻译成功：${result.elapsedMs} ms`);
  } catch (error) {
    translationOutput.textContent = `翻译失败：${error.message}`;
    appendDiagnostic(`翻译失败：${error.message}`);
  } finally {
    translateButton.disabled = false;
  }
});
