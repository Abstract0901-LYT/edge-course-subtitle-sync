"use strict";

import { createTranslationTaskBatches } from "./translation-task-packager.js";

const MAX_MANUAL_FILE_BYTES = 20 * 1024 * 1024;
const query = new URLSearchParams(window.location.search);
const sourceTabIdText = query.get("sourceTabId");
const sourceTabId = sourceTabIdText && /^\d+$/.test(sourceTabIdText)
  ? Number(sourceTabIdText)
  : Number.NaN;

const sourceFileWarning = document.querySelector("#source-file-warning");
const sourceState = document.querySelector("#source-state");
const sourceMessage = document.querySelector("#source-message");
const autoFetchButton = document.querySelector("#auto-fetch-button");
const manualFileInput = document.querySelector("#manual-file-input");
const resultCard = document.querySelector("#result-card");
const batchCount = document.querySelector("#batch-count");
const sourceSummary = document.querySelector("#source-summary");
const batchList = document.querySelector("#batch-list");

let currentResult = null;

function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.round(Number(ms) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function setSourceState(state, message) {
  const labels = {
    idle: "等待获取",
    working: "正在处理",
    ready: "已经生成",
    error: "需要处理"
  };
  sourceState.dataset.state = state;
  sourceState.textContent = labels[state] || labels.idle;
  sourceMessage.textContent = message;
}

function setBusy(busy) {
  autoFetchButton.disabled = busy || !Number.isInteger(sourceTabId);
  manualFileInput.disabled = busy;
}

function downloadTaskPackage(batch) {
  const blob = new Blob(
    [`${JSON.stringify(batch.taskPackage, null, 2)}\n`],
    { type: "application/json;charset=utf-8" }
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = batch.fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderSourceSummary(result) {
  const source = result.source;
  sourceSummary.replaceChildren();

  const entries = [
    ["源文件", source.originalFileName],
    ["课程长度", formatClock(source.durationMs)],
    ["原始单词", `${source.wordCount} 个`],
    ["本地分段", `${source.segmentCount} 段`]
  ];

  for (const [term, description] of entries) {
    const group = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = term;
    dd.textContent = description;
    group.append(dt, dd);
    sourceSummary.append(group);
  }
}

function renderBatches(result) {
  currentResult = result;
  renderSourceSummary(result);
  batchList.replaceChildren();
  batchCount.textContent = `${result.batches.length} 包`;

  result.batches.forEach((batch, index) => {
    const item = document.createElement("article");
    const details = document.createElement("div");
    const title = document.createElement("h3");
    const meta = document.createElement("p");
    const fileName = document.createElement("small");
    const button = document.createElement("button");

    item.className = "batch-item";
    details.className = "batch-details";
    title.textContent = `第 ${batch.summary.batchIndex} 包`;
    meta.textContent = `${formatClock(batch.summary.startMs)}–${formatClock(batch.summary.endMs)} · ${batch.summary.segmentCount} 段 · ${batch.summary.wordCount} 词`;
    fileName.textContent = batch.fileName;
    button.className = "download-button";
    button.type = "button";
    button.textContent = "下载任务包";
    button.dataset.batchIndex = String(index);

    details.append(title, meta, fileName);
    item.append(details, button);
    batchList.append(item);
  });

  resultCard.hidden = false;
  resultCard.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function buildFromAutomaticDownload() {
  if (!Number.isInteger(sourceTabId)) {
    throw new Error("没有关联的课程标签页，请返回课程页面后从插件弹窗重新打开本页面");
  }

  const response = await chrome.runtime.sendMessage({
    type: "ECST_BUILD_AI_TASKS",
    sourceTabId
  });

  if (!response?.ok || !response.result) {
    throw new Error(response?.error || "插件后台没有返回任务包");
  }

  return response.result;
}

async function buildFromManualFile(file) {
  if (!file) {
    throw new Error("没有选择文件");
  }
  if (file.size > MAX_MANUAL_FILE_BYTES) {
    throw new Error("文件超过 20 MB 安全上限");
  }

  const sourceText = await file.text();
  let records;
  try {
    records = JSON.parse(sourceText);
  } catch {
    throw new Error("所选文件不是有效的 JSON");
  }

  return createTranslationTaskBatches(records, {
    originalFileName: file.name,
    sourceText
  });
}

async function runBuild(builder, workingMessage) {
  setBusy(true);
  setSourceState("working", workingMessage);

  try {
    const result = await builder();
    renderBatches(result);
    setSourceState(
      "ready",
      `已生成 ${result.batches.length} 个任务包。可以逐个下载并交给 AI 翻译。`
    );
  } catch (error) {
    currentResult = null;
    resultCard.hidden = true;
    setSourceState("error", error.message);
  } finally {
    setBusy(false);
    manualFileInput.value = "";
  }
}

async function refreshCandidateStatus() {
  if (!Number.isInteger(sourceTabId)) {
    autoFetchButton.disabled = true;
    setSourceState(
      "idle",
      "当前从设置入口打开。可以手动选择官网 JSON；自动获取需从课程页面关联打开。"
    );
    return;
  }

  try {
    const response = await chrome.runtime.sendMessage({
      type: "ECST_GET_AI_TASK_STATUS",
      sourceTabId
    });
    if (response?.ok && response.candidateCount > 0) {
      setSourceState(
        "idle",
        `已在课程页面发现 ${response.candidateCount} 个官网附件候选，可以自动获取。`
      );
    }
  } catch {
    // 自动获取按钮会在用户点击时给出更具体的错误，初始化失败不阻塞手动上传。
  }
}

autoFetchButton.addEventListener("click", () => {
  void runBuild(buildFromAutomaticDownload, "正在读取官网附件并生成任务包……");
});

manualFileInput.addEventListener("change", () => {
  const [file] = manualFileInput.files || [];
  void runBuild(
    () => buildFromManualFile(file),
    "正在校验本地 JSON 并生成任务包……"
  );
});

batchList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-batch-index]");
  if (!button || !currentResult) {
    return;
  }
  const batch = currentResult.batches[Number(button.dataset.batchIndex)];
  if (batch) {
    downloadTaskPackage(batch);
    button.textContent = "已开始下载";
    window.setTimeout(() => {
      button.textContent = "重新下载";
    }, 1200);
  }
});

sourceFileWarning.hidden = location.protocol === "chrome-extension:";
void refreshCandidateStatus();
