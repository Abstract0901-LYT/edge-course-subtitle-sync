import {
  createTranslationTaskBatches,
  segmentTranscript,
  translationTaskConstants,
  validateTranslationResultPackage
} from "./translation-task-packager.js";
import {
  getCurrentTranslationProject,
  saveCurrentTranslationProject
} from "./translation-project-store.js";

"use strict";

const DEFAULT_SETTINGS = {
  enabled: true,
  showChinese: true,
  showEnglish: true
};

const enabledToggle = document.querySelector("#enabled-toggle");
const chineseToggle = document.querySelector("#chinese-toggle");
const englishToggle = document.querySelector("#english-toggle");
const clearCacheButton = document.querySelector("#clear-cache-button");
const cacheCount = document.querySelector("#cache-count");
const cacheStatus = document.querySelector("#cache-status");
const openSettingsButton = document.querySelector("#open-settings-button");
const taskFileInput = document.querySelector("#task-file-input");
const taskFileName = document.querySelector("#task-file-name");
const taskBatchCount = document.querySelector("#task-batch-count");
const generateTaskButton = document.querySelector("#generate-task-button");
const taskState = document.querySelector("#task-state");
const taskStatus = document.querySelector("#task-status");
const taskResult = document.querySelector("#task-result");
const taskResultCount = document.querySelector("#task-result-count");
const taskResultTotal = document.querySelector("#task-result-total");
const taskResultInput = document.querySelector("#task-result-input");
const taskImportProgress = document.querySelector("#task-import-progress");
const taskImportStatus = document.querySelector("#task-import-status");
const taskBatchList = document.querySelector("#task-batch-list");
const modelState = document.querySelector("#model-state");
const modelMessage = document.querySelector("#model-message");
const modelProgressTrack = document.querySelector("#model-progress-track");
const modelProgressBar = document.querySelector("#model-progress-bar");
const modelDetails = document.querySelector("#model-details");
const MODEL_STATE_LABELS = {
  idle: "未启动",
  preparing: "准备中",
  translating: "翻译中",
  ready: "已就绪",
  error: "异常"
};
let statusRefreshInProgress = false;
let selectedTaskSource = null;
let generatedTaskResult = null;
let currentTaskProject = null;

const MAX_TASK_FILE_BYTES = 20 * 1024 * 1024;

async function notifyTranslationProjectUpdated() {
  await chrome.storage.local.set({
    ecstTranslationProjectEpoch: Date.now()
  });
}

function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.round(Number(ms) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function setTaskState(state, label, message = "") {
  taskState.dataset.state = state;
  taskState.textContent = label;
  taskStatus.textContent = message;
}

function clearTaskResult() {
  generatedTaskResult = null;
  taskResult.hidden = true;
  taskBatchList.replaceChildren();
  taskImportStatus.textContent = "";
}

function setTaskBusy(busy) {
  taskFileInput.disabled = busy;
  taskBatchCount.disabled = busy || !selectedTaskSource;
  generateTaskButton.disabled = busy || !selectedTaskSource;
  taskResultInput.disabled = busy || !currentTaskProject;
}

function configureBatchCountOptions(segmentCount) {
  const maximumCount = Math.min(
    translationTaskConstants.maxFixedBatchCount,
    segmentCount
  );
  for (const option of taskBatchCount.options) {
    option.disabled = Number(option.value) > maximumCount;
  }
  return maximumCount;
}

function downloadTaskPackage(batch, button) {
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

  button.textContent = "已开始下载";
  window.setTimeout(() => {
    button.textContent = "重新下载";
  }, 1200);
}

function renderTaskResult(result) {
  generatedTaskResult = result;
  const translationResults = result.translationResults || {};
  const importedCount = result.batches.filter(
    (batch) => translationResults[batch.taskPackage.taskId]
  ).length;
  taskResultCount.textContent = `${result.batches.length} 个任务包`;
  taskResultTotal.textContent = `${result.source.wordCount} 词 · ${formatClock(result.source.durationMs)}`;
  taskImportProgress.textContent = `已导入 ${importedCount}/${result.batches.length} 包`;
  taskResultInput.disabled = false;
  taskBatchList.replaceChildren();

  result.batches.forEach((batch, index) => {
    const item = document.createElement("article");
    const details = document.createElement("div");
    const title = document.createElement("strong");
    const meta = document.createElement("span");
    const fileName = document.createElement("small");
    const actions = document.createElement("div");
    const importState = document.createElement("span");
    const button = document.createElement("button");
    const imported = Boolean(translationResults[batch.taskPackage.taskId]);

    item.className = "task-batch-item";
    details.className = "task-batch-details";
    actions.className = "task-batch-actions";
    importState.className = "task-batch-import-state";
    importState.dataset.imported = String(imported);
    importState.textContent = imported ? "已导入" : "待翻译";
    title.textContent = `第 ${batch.summary.batchIndex} 包`;
    meta.textContent = `${batch.summary.wordCount} 词 · ${formatClock(batch.summary.startMs)}–${formatClock(batch.summary.endMs)}`;
    fileName.textContent = batch.fileName;
    button.type = "button";
    button.className = "task-download-button";
    button.dataset.batchIndex = String(index);
    button.textContent = "下载";

    details.append(title, meta, fileName);
    actions.append(importState, button);
    item.append(details, actions);
    taskBatchList.append(item);
  });

  taskResult.hidden = false;
}

function hasSameTaskStructure(project, result) {
  if (
    !project ||
    project.source?.sourceFileSha256 !== result.source?.sourceFileSha256 ||
    project.batches?.length !== result.batches?.length
  ) {
    return false;
  }

  return project.batches.every(
    (batch, index) =>
      batch.taskPackage?.taskId === result.batches[index]?.taskPackage?.taskId
  );
}

function createStoredTaskProject(result, previousProject) {
  const keepTranslations = hasSameTaskStructure(previousProject, result);
  return {
    createdAt: keepTranslations
      ? previousProject.createdAt
      : new Date().toISOString(),
    source: result.source,
    timeline: result.timeline,
    batches: result.batches,
    translationResults: keepTranslations
      ? previousProject.translationResults || {}
      : {}
  };
}

async function restoreCurrentTaskProject() {
  const project = await getCurrentTranslationProject();
  if (!project?.source || !Array.isArray(project.batches)) {
    return;
  }

  currentTaskProject = project;
  selectedTaskSource = null;
  configureBatchCountOptions(project.source.segmentCount);
  taskBatchCount.value = String(project.batches.length);
  taskFileName.textContent = project.source.originalFileName;
  renderTaskResult(project);
  setTaskBusy(false);

  const importedCount = Object.keys(project.translationResults || {}).length;
  setTaskState(
    "ready",
    "已恢复",
    `已恢复本地项目：${project.batches.length} 个任务包，已导入 ${importedCount} 包译文。`
  );
}

async function readTaskSourceFile(file) {
  if (!file) {
    throw new Error("没有选择文件");
  }
  if (file.size > MAX_TASK_FILE_BYTES) {
    throw new Error("文件超过 20 MB 安全上限");
  }

  const sourceText = await file.text();
  let records;
  try {
    records = JSON.parse(sourceText);
  } catch {
    throw new Error("所选文件不是有效的 JSON");
  }

  const { words, segments } = segmentTranscript(records);
  const durationMs = words.at(-1).e - words[0].s;
  const maximumCount = configureBatchCountOptions(segments.length);
  const suggestedCount = Math.min(
    maximumCount,
    Math.max(
      translationTaskConstants.minFixedBatchCount,
      Math.round(durationMs / translationTaskConstants.targetBatchMs)
    )
  );

  selectedTaskSource = {
    originalFileName: file.name,
    sourceText,
    records,
    wordCount: words.length,
    segmentCount: segments.length,
    durationMs
  };
  taskBatchCount.value = String(suggestedCount);
  taskFileName.textContent = file.name;
  clearTaskResult();
  setTaskState(
    "ready",
    "已读取",
    `${words.length} 词 · ${segments.length} 段 · ${formatClock(durationMs)}；建议 ${suggestedCount} 包，可自行调整。`
  );
}

async function importTranslationResultFiles(files) {
  if (!currentTaskProject) {
    throw new Error("当前没有可接收译文的翻译项目");
  }

  const selectedFiles = Array.from(files || []);
  if (selectedFiles.length === 0) {
    throw new Error("没有选择翻译结果文件");
  }

  const nextResults = {
    ...(currentTaskProject.translationResults || {})
  };
  const failures = [];
  let importedCount = 0;
  let replacedCount = 0;

  for (const file of selectedFiles) {
    try {
      if (file.size > MAX_TASK_FILE_BYTES) {
        throw new Error("文件超过 20 MB 安全上限");
      }

      const sourceText = await file.text();
      let resultPackage;
      try {
        resultPackage = JSON.parse(sourceText);
      } catch {
        throw new Error("不是有效的 JSON");
      }

      const matchingBatch = currentTaskProject.batches.find(
        (batch) => batch.taskPackage.taskId === resultPackage?.taskId
      );
      if (!matchingBatch) {
        throw new Error("taskId 不属于当前翻译项目");
      }

      const normalizedResult = validateTranslationResultPackage(
        matchingBatch.taskPackage,
        resultPackage
      );
      if (nextResults[normalizedResult.taskId]) {
        replacedCount += 1;
      } else {
        importedCount += 1;
      }
      nextResults[normalizedResult.taskId] = {
        fileName: file.name,
        importedAt: new Date().toISOString(),
        resultPackage: normalizedResult
      };
    } catch (error) {
      failures.push(`${file.name}：${error.message}`);
    }
  }

  if (importedCount > 0 || replacedCount > 0) {
    currentTaskProject = await saveCurrentTranslationProject({
      ...currentTaskProject,
      translationResults: nextResults
    });
    await notifyTranslationProjectUpdated();
    renderTaskResult(currentTaskProject);
  }

  const completedCount = Object.keys(nextResults).length;
  const messages = [
    `当前已导入 ${completedCount}/${currentTaskProject.batches.length} 包`
  ];
  if (importedCount > 0) {
    messages.push(`新增 ${importedCount} 包`);
  }
  if (replacedCount > 0) {
    messages.push(`更新 ${replacedCount} 包`);
  }
  if (failures.length > 0) {
    messages.push(`失败 ${failures.length} 个：${failures.slice(0, 2).join("；")}`);
  }

  taskImportStatus.textContent = messages.join("；");
  setTaskState(
    failures.length > 0 ? "error" : "ready",
    failures.length > 0 ? "部分失败" : "已导入",
    completedCount === currentTaskProject.batches.length
      ? "所有中文结果包已齐全，可以进入字幕播放接入阶段。"
      : `中文结果已保存，关闭弹窗后仍会保留（${completedCount}/${currentTaskProject.batches.length}）。`
  );
}

function updateChildState() {
  const disabled = !enabledToggle.checked;
  chineseToggle.disabled = disabled;
  englishToggle.disabled = disabled;
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  enabledToggle.checked = stored.enabled !== false;
  chineseToggle.checked = stored.showChinese !== false;
  englishToggle.checked = stored.showEnglish !== false;
  updateChildState();
}

async function refreshCacheCount() {
  const response = await chrome.runtime.sendMessage({ type: "ECST_GET_CACHE_INFO" });
  if (!response?.ok) {
    throw new Error(response?.error || "无法读取缓存状态");
  }
  cacheCount.textContent = String(response.count ?? 0);
}

async function refreshRuntimeStatus() {
  if (statusRefreshInProgress || document.hidden) {
    return;
  }

  statusRefreshInProgress = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: "ECST_GET_RUNTIME_STATUS" });
    if (!response?.ok || !response.status) {
      throw new Error(response?.error || "无法读取模型状态");
    }

    const status = response.status;
    const state = MODEL_STATE_LABELS[status.state] ? status.state : "idle";
    const progress = Number.isFinite(status.progress)
      ? Math.max(0, Math.min(100, status.progress))
      : 0;
    const details = [];

    modelState.dataset.state = state;
    modelState.textContent = MODEL_STATE_LABELS[state];
    modelMessage.textContent = status.message || "等待本地翻译任务。";
    modelProgressTrack.hidden = state !== "preparing";
    modelProgressBar.style.width = `${progress}%`;
    cacheCount.textContent = String(response.cacheCount ?? 0);

    if (state === "preparing") {
      details.push(`${Math.round(progress)}%`);
    }
    if (status.file) {
      details.push(status.file);
    }
    if (Number(status.pendingCount) > 0) {
      details.push(`待处理 ${status.pendingCount} 条`);
    }
    if (state === "ready" && Number.isFinite(status.lastElapsedMs)) {
      details.push(`上一条耗时 ${status.lastElapsedMs} ms`);
    }
    modelDetails.textContent = details.join(" · ");
  } finally {
    statusRefreshInProgress = false;
  }
}

enabledToggle.addEventListener("change", async () => {
  updateChildState();
  await chrome.storage.local.set({ enabled: enabledToggle.checked });
});

chineseToggle.addEventListener("change", async () => {
  await chrome.storage.local.set({ showChinese: chineseToggle.checked });
});

englishToggle.addEventListener("change", async () => {
  await chrome.storage.local.set({ showEnglish: englishToggle.checked });
});

clearCacheButton.addEventListener("click", async () => {
  clearCacheButton.disabled = true;
  cacheStatus.textContent = "正在清理……";

  try {
    const response = await chrome.runtime.sendMessage({ type: "ECST_CLEAR_CACHE" });
    if (!response?.ok) {
      throw new Error(response?.error || "缓存清理失败");
    }
    cacheCount.textContent = "0";
    cacheStatus.textContent = "译文缓存已清空，模型文件仍保留。";
  } catch (error) {
    cacheStatus.textContent = `清理失败：${error.message}`;
  } finally {
    clearCacheButton.disabled = false;
  }
});

taskFileInput.addEventListener("change", async () => {
  const [file] = taskFileInput.files || [];
  selectedTaskSource = null;
  clearTaskResult();
  setTaskBusy(true);
  setTaskState("working", "读取中", "正在校验官网 JSON 并计算建议包数……");

  try {
    await readTaskSourceFile(file);
  } catch (error) {
    selectedTaskSource = null;
    if (currentTaskProject) {
      taskFileName.textContent = currentTaskProject.source.originalFileName;
      renderTaskResult(currentTaskProject);
    } else {
      taskFileName.textContent = "尚未选择有效文件";
    }
    setTaskState("error", "需要处理", error.message);
  } finally {
    setTaskBusy(false);
  }
});

taskBatchCount.addEventListener("change", () => {
  if (!selectedTaskSource) {
    return;
  }
  clearTaskResult();
  setTaskState(
    "ready",
    "待生成",
    `已选择分成 ${taskBatchCount.value} 包，点击下方按钮重新生成。`
  );
});

generateTaskButton.addEventListener("click", async () => {
  if (!selectedTaskSource) {
    return;
  }

  setTaskBusy(true);
  clearTaskResult();
  setTaskState("working", "生成中", "正在均衡词数并选择完整句子边界……");

  try {
    const result = await createTranslationTaskBatches(
      selectedTaskSource.records,
      {
        originalFileName: selectedTaskSource.originalFileName,
        sourceText: selectedTaskSource.sourceText,
        batchCount: Number(taskBatchCount.value)
      }
    );

    if (
      currentTaskProject &&
      !hasSameTaskStructure(currentTaskProject, result)
    ) {
      const shouldReplace = window.confirm(
        "生成新的分包会替换当前翻译项目，并清除已经导入的中文结果。是否继续？"
      );
      if (!shouldReplace) {
        renderTaskResult(currentTaskProject);
        taskBatchCount.value = String(currentTaskProject.batches.length);
        setTaskState(
          "ready",
          "已保留",
          "已取消替换，当前翻译项目保持不变。"
        );
        return;
      }
    }

    const project = createStoredTaskProject(result, currentTaskProject);
    currentTaskProject = await saveCurrentTranslationProject(project);
    await notifyTranslationProjectUpdated();
    renderTaskResult(currentTaskProject);
    setTaskState(
      "ready",
      "已保存",
      `已经生成并保存 ${result.batches.length} 个任务包，关闭弹窗后仍会保留。`
    );
  } catch (error) {
    setTaskState("error", "生成失败", error.message);
  } finally {
    setTaskBusy(false);
  }
});

taskResultInput.addEventListener("change", async () => {
  const files = taskResultInput.files;
  setTaskBusy(true);
  setTaskState("working", "导入中", "正在核对 taskId、片段 ID 和中文译文……");
  taskImportStatus.textContent = "";

  try {
    await importTranslationResultFiles(files);
  } catch (error) {
    setTaskState("error", "导入失败", error.message);
  } finally {
    taskResultInput.value = "";
    setTaskBusy(false);
  }
});

taskBatchList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-batch-index]");
  if (!button || !generatedTaskResult) {
    return;
  }

  const batch = generatedTaskResult.batches[Number(button.dataset.batchIndex)];
  if (batch) {
    downloadTaskPackage(batch, button);
  }
});

openSettingsButton.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "ECST_OPEN_SETTINGS" });
  window.close();
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    void refreshRuntimeStatus();
  }
});

window.setInterval(() => {
  void refreshRuntimeStatus().catch((error) => {
    modelState.dataset.state = "error";
    modelState.textContent = "异常";
    modelMessage.textContent = `状态读取失败：${error.message}`;
  });
}, 800);

void restoreCurrentTaskProject().catch((error) => {
  setTaskState("error", "恢复失败", `无法恢复本地翻译项目：${error.message}`);
});

Promise.all([loadSettings(), refreshCacheCount(), refreshRuntimeStatus()]).catch((error) => {
  cacheStatus.textContent = `扩展状态读取失败：${error.message}`;
});
