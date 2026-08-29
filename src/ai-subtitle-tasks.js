import {
  createTranslationTaskBatches,
  segmentTranscript,
  translationTaskConstants,
  validateTranslationResultPackage
} from "./translation-task-packager.js";
import {
  createCourse,
  createTranslationRecording,
  deleteCourse,
  deleteRecording,
  getCourseCatalog,
  saveTranslationRecording,
  setCurrentRecording,
  updateCourse,
  updateRecordingDetails
} from "./translation-project-store.js";

"use strict";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const query = new URLSearchParams(window.location.search);
const sourceTabIdText = query.get("sourceTabId");
const sourceTabId = sourceTabIdText && /^\d+$/.test(sourceTabIdText)
  ? Number(sourceTabIdText)
  : Number.NaN;

const sourceFileWarning = document.querySelector("#source-file-warning");
const courseSelect = document.querySelector("#course-select");
const courseNameInput = document.querySelector("#course-name-input");
const courseCodeInput = document.querySelector("#course-code-input");
const courseTermInput = document.querySelector("#course-term-input");
const newCourseButton = document.querySelector("#new-course-button");
const saveCourseButton = document.querySelector("#save-course-button");
const deleteCourseButton = document.querySelector("#delete-course-button");
const newRecordingButton = document.querySelector("#new-recording-button");
const recordingList = document.querySelector("#recording-list");
const courseRecordingCount = document.querySelector("#course-recording-count");
const courseManagerStatus = document.querySelector("#course-manager-status");
const recordingTitleInput = document.querySelector("#recording-title-input");
const taskBatchCount = document.querySelector("#task-batch-count");
const sourceState = document.querySelector("#source-state");
const sourceMessage = document.querySelector("#source-message");
const autoFetchButton = document.querySelector("#auto-fetch-button");
const manualFileInput = document.querySelector("#manual-file-input");
const generateTaskButton = document.querySelector("#generate-task-button");
const resultCard = document.querySelector("#result-card");
const batchCount = document.querySelector("#batch-count");
const sourceSummary = document.querySelector("#source-summary");
const batchList = document.querySelector("#batch-list");
const translationResultInput = document.querySelector("#translation-result-input");
const translationImportStatus = document.querySelector("#translation-import-status");
const saveRecordingTitleButton = document.querySelector("#save-recording-title-button");
const deleteRecordingButton = document.querySelector("#delete-recording-button");
const cacheCount = document.querySelector("#cache-count");
const clearCacheButton = document.querySelector("#clear-cache-button");
const cacheStatus = document.querySelector("#cache-status");

let catalog = null;
let selectedCourseId = null;
let selectedRecordingId = null;
let selectedSource = null;
let currentResult = null;
let busy = false;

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
    ready: "可以使用",
    error: "需要处理"
  };
  sourceState.dataset.state = state;
  sourceState.textContent = labels[state] || labels.idle;
  sourceMessage.textContent = message;
}

function setBusy(value) {
  busy = value;
  autoFetchButton.disabled = value || !Number.isInteger(sourceTabId);
  manualFileInput.disabled = value;
  generateTaskButton.disabled = value || !selectedSource;
  taskBatchCount.disabled = value || !selectedSource;
  translationResultInput.disabled = value || !selectedRecordingId;
  saveRecordingTitleButton.disabled = value || !selectedRecordingId;
  deleteRecordingButton.disabled = value || !selectedRecordingId;
}

async function notifyProjectUpdated() {
  await chrome.storage.local.set({ ecstTranslationProjectEpoch: Date.now() });
}

function currentCourse() {
  return catalog?.courses.find((item) => item.id === selectedCourseId) || null;
}

function currentRecording() {
  return catalog?.recordings.find((item) => item.id === selectedRecordingId) || null;
}

function progressFor(recording) {
  const imported = Object.keys(recording.translationResults || {}).length;
  const total = Array.isArray(recording.batches) ? recording.batches.length : 0;
  if (total === 0) return "尚未生成任务";
  if (imported === total) return `翻译完成 · ${total}/${total} 包`;
  return `已导入 ${imported}/${total} 包`;
}

function configureBatchOptions(segmentCount) {
  const maximum = Math.min(
    translationTaskConstants.maxFixedBatchCount,
    segmentCount
  );
  for (const option of taskBatchCount.options) {
    option.disabled = Number(option.value) > maximum;
  }
  return maximum;
}

function renderCourseFields() {
  const course = currentCourse();
  courseNameInput.value = course?.name || "";
  courseCodeInput.value = course?.code || "";
  courseTermInput.value = course?.term || "";
  saveCourseButton.disabled = !course || busy;
  deleteCourseButton.disabled = !course || busy;
  newRecordingButton.disabled = !course || busy;
}

function renderRecordingList() {
  const recordings = catalog?.recordings.filter(
    (item) => item.courseId === selectedCourseId
  ) || [];
  recordingList.replaceChildren();
  courseRecordingCount.textContent = `${recordings.length} 段录像`;

  if (recordings.length === 0) {
    const empty = document.createElement("p");
    empty.className = "recording-empty-state";
    empty.textContent = "这门课程还没有录像。点击“添加录像”后选择官网 JSON。";
    recordingList.append(empty);
    return;
  }

  for (const recording of recordings) {
    const item = document.createElement("article");
    const details = document.createElement("div");
    const title = document.createElement("strong");
    const meta = document.createElement("span");
    const actions = document.createElement("div");
    const moveControl = document.createElement("div");
    const moveSelect = document.createElement("select");
    const moveButton = document.createElement("button");
    const openButton = document.createElement("button");
    const renameButton = document.createElement("button");
    const removeButton = document.createElement("button");
    item.className = "recording-manager-item";
    item.dataset.current = String(recording.id === selectedRecordingId);
    title.textContent = recording.title;
    meta.textContent = progressFor(recording);
    openButton.type = "button";
    openButton.className = "secondary-button";
    openButton.dataset.action = "open";
    openButton.dataset.recordingId = recording.id;
    openButton.textContent = recording.id === selectedRecordingId ? "当前录像" : "打开";
    renameButton.type = "button";
    renameButton.className = "secondary-button";
    renameButton.dataset.action = "rename";
    renameButton.dataset.recordingId = recording.id;
    renameButton.textContent = "重命名";
    moveControl.className = "recording-move-control";
    moveSelect.dataset.recordingId = recording.id;
    moveSelect.setAttribute("aria-label", `选择“${recording.title}”要移动到的课程`);
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "移动到……";
    moveSelect.append(placeholder);
    for (const course of catalog.courses) {
      if (course.id === recording.courseId) continue;
      const option = document.createElement("option");
      option.value = course.id;
      option.textContent = course.name;
      moveSelect.append(option);
    }
    moveButton.type = "button";
    moveButton.className = "secondary-button";
    moveButton.dataset.action = "move";
    moveButton.dataset.recordingId = recording.id;
    moveButton.textContent = "移动";
    moveButton.disabled = catalog.courses.length < 2;
    moveControl.append(moveSelect, moveButton);
    removeButton.type = "button";
    removeButton.className = "danger-button";
    removeButton.dataset.action = "delete";
    removeButton.dataset.recordingId = recording.id;
    removeButton.textContent = "删除";
    details.append(title, meta);
    actions.append(moveControl, openButton, renameButton, removeButton);
    item.append(details, actions);
    recordingList.append(item);
  }
}

function renderCourseSelect() {
  courseSelect.replaceChildren();
  for (const course of catalog?.courses || []) {
    const option = document.createElement("option");
    option.value = course.id;
    option.textContent = course.name;
    courseSelect.append(option);
  }
  courseSelect.value = selectedCourseId || "";
  renderCourseFields();
  renderRecordingList();
}

function renderSourceSummary(result) {
  const source = result.source;
  sourceSummary.replaceChildren();
  const entries = [
    ["源文件", source.originalFileName],
    ["录像长度", formatClock(source.durationMs)],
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

function renderResult(result) {
  currentResult = result;
  renderSourceSummary(result);
  batchList.replaceChildren();
  const translationResults = result.translationResults || {};
  const imported = result.batches.filter(
    (batch) => translationResults[batch.taskPackage.taskId]
  ).length;
  batchCount.textContent = `${imported}/${result.batches.length} 包译文`;

  result.batches.forEach((batch, index) => {
    const item = document.createElement("article");
    const details = document.createElement("div");
    const title = document.createElement("h3");
    const meta = document.createElement("p");
    const fileName = document.createElement("small");
    const actions = document.createElement("div");
    const importState = document.createElement("span");
    const button = document.createElement("button");
    const isImported = Boolean(translationResults[batch.taskPackage.taskId]);
    item.className = "batch-item";
    details.className = "batch-details";
    actions.className = "batch-actions";
    importState.className = "batch-import-state";
    importState.dataset.imported = String(isImported);
    importState.textContent = isImported ? "已导入" : "待翻译";
    title.textContent = `第 ${batch.summary.batchIndex} 包`;
    meta.textContent = `${formatClock(batch.summary.startMs)}–${formatClock(batch.summary.endMs)} · ${batch.summary.segmentCount} 段 · ${batch.summary.wordCount} 词`;
    fileName.textContent = batch.fileName;
    button.className = "download-button";
    button.type = "button";
    button.textContent = "下载任务包";
    button.dataset.batchIndex = String(index);
    details.append(title, meta, fileName);
    actions.append(importState, button);
    item.append(details, actions);
    batchList.append(item);
  });

  resultCard.hidden = false;
  setBusy(false);
}

function clearTaskPanel() {
  selectedSource = null;
  currentResult = null;
  taskBatchCount.disabled = true;
  generateTaskButton.disabled = true;
  translationImportStatus.textContent = "";
  resultCard.hidden = true;
}

async function refreshCatalog(courseId = selectedCourseId, recordingId = selectedRecordingId) {
  catalog = await getCourseCatalog();
  selectedCourseId = catalog.courses.some((item) => item.id === courseId)
    ? courseId
    : catalog.currentCourseId || catalog.courses[0]?.id || null;
  selectedRecordingId = catalog.recordings.some((item) => item.id === recordingId)
    ? recordingId
    : null;
  renderCourseSelect();
}

async function openRecording(recordingId) {
  const recording = catalog.recordings.find((item) => item.id === recordingId);
  if (!recording) return;
  selectedCourseId = recording.courseId;
  selectedRecordingId = recording.id;
  await setCurrentRecording(recording.id);
  await notifyProjectUpdated();
  clearTaskPanel();
  recordingTitleInput.value = recording.title;
  configureBatchOptions(recording.source?.segmentCount || 1);
  taskBatchCount.value = String(recording.batches?.length || 1);
  renderResult(recording);
  renderCourseSelect();
  setSourceState(
    "ready",
    `已打开“${recording.title}”。可以下载任务包、导入译文或更换源 JSON。`
  );
}

function prepareNewRecording() {
  if (!currentCourse()) return;
  selectedRecordingId = null;
  clearTaskPanel();
  const count = catalog.recordings.filter(
    (item) => item.courseId === selectedCourseId
  ).length;
  recordingTitleInput.value = `录像 ${count + 1}`;
  renderRecordingList();
  setSourceState(
    "idle",
    `正在向“${currentCourse().name}”添加录像。请自动获取或手动选择官网 JSON。`
  );
  document.querySelector("#ai-task-tools").scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
  setBusy(false);
}

async function readManualFile(file) {
  if (!file) throw new Error("没有选择文件");
  if (file.size > MAX_FILE_BYTES) throw new Error("文件超过 20 MB 安全上限");
  const sourceText = await file.text();
  let records;
  try {
    records = JSON.parse(sourceText);
  } catch {
    throw new Error("所选文件不是有效的 JSON");
  }
  const { words, segments } = segmentTranscript(records);
  const durationMs = words.at(-1).e - words[0].s;
  const maximum = configureBatchOptions(segments.length);
  const suggested = Math.min(
    maximum,
    Math.max(
      translationTaskConstants.minFixedBatchCount,
      Math.round(durationMs / translationTaskConstants.targetBatchMs)
    )
  );
  selectedSource = {
    originalFileName: file.name,
    sourceText,
    records,
    wordCount: words.length,
    segmentCount: segments.length,
    durationMs
  };
  taskBatchCount.value = String(suggested);
  if (!recordingTitleInput.value.trim() || /^录像 \d+$/.test(recordingTitleInput.value.trim())) {
    recordingTitleInput.value = file.name.replace(/\.json$/i, "");
  }
  setSourceState(
    "ready",
    `已读取 ${words.length} 词、${segments.length} 段；建议分成 ${suggested} 包。`
  );
}

function sameTaskStructure(recording, result) {
  return Boolean(
    recording &&
    recording.source?.sourceFileSha256 === result.source?.sourceFileSha256 &&
    recording.batches?.length === result.batches?.length &&
    recording.batches.every(
      (batch, index) =>
        batch.taskPackage?.taskId === result.batches[index]?.taskPackage?.taskId
    )
  );
}

async function saveGeneratedResult(result) {
  const previous = currentRecording();
  const keepTranslations = sameTaskStructure(previous, result);
  if (previous && !keepTranslations) {
    const confirmed = window.confirm(
      `这会替换录像“${previous.title}”的时间轴和任务包，并清除已导入译文。是否继续？`
    );
    if (!confirmed) {
      renderResult(previous);
      setSourceState("ready", "已取消替换，当前录像和已导入译文保持不变。");
      return null;
    }
  }
  const title = recordingTitleInput.value.trim() ||
    result.source.originalFileName.replace(/\.json$/i, "") ||
    "未命名录像";
  const project = {
    createdAt: keepTranslations ? previous.createdAt : new Date().toISOString(),
    source: result.source,
    timeline: result.timeline,
    batches: result.batches,
    translationResults: keepTranslations ? previous.translationResults || {} : {}
  };
  const stored = previous
    ? await saveTranslationRecording({
      ...previous,
      ...project,
      title,
      courseId: selectedCourseId
    })
    : await createTranslationRecording({
      courseId: selectedCourseId,
      title,
      project
    });
  selectedRecordingId = stored.id;
  await notifyProjectUpdated();
  await refreshCatalog(selectedCourseId, stored.id);
  recordingTitleInput.value = stored.title;
  renderResult(stored);
  setSourceState(
    "ready",
    `已保存 ${stored.batches.length} 个任务包。播放时可在插件弹窗中选择这段录像。`
  );
  return stored;
}

async function buildFromAutomaticDownload() {
  if (!Number.isInteger(sourceTabId)) {
    throw new Error("没有关联的课程标签页，请返回课程页面后从插件弹窗重新打开设置");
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

async function importTranslationResults(files) {
  const recording = currentRecording();
  if (!recording) throw new Error("当前没有可接收译文的录像");
  const selectedFiles = Array.from(files || []);
  if (selectedFiles.length === 0) throw new Error("没有选择翻译结果文件");
  const nextResults = { ...(recording.translationResults || {}) };
  const failures = [];
  let added = 0;
  let replaced = 0;

  for (const file of selectedFiles) {
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error("文件超过 20 MB 安全上限");
      let resultPackage;
      try {
        resultPackage = JSON.parse(await file.text());
      } catch {
        throw new Error("不是有效的 JSON");
      }
      const batch = recording.batches.find(
        (item) => item.taskPackage.taskId === resultPackage?.taskId
      );
      if (!batch) throw new Error("taskId 不属于当前录像");
      const normalized = validateTranslationResultPackage(
        batch.taskPackage,
        resultPackage
      );
      if (nextResults[normalized.taskId]) replaced += 1;
      else added += 1;
      nextResults[normalized.taskId] = {
        fileName: file.name,
        importedAt: new Date().toISOString(),
        resultPackage: normalized
      };
    } catch (error) {
      failures.push(`${file.name}：${error.message}`);
    }
  }

  if (added || replaced) {
    const stored = await saveTranslationRecording({
      ...recording,
      translationResults: nextResults
    });
    await notifyProjectUpdated();
    await refreshCatalog(selectedCourseId, stored.id);
    renderResult(stored);
  }
  const completed = Object.keys(nextResults).length;
  translationImportStatus.textContent = [
    `当前已导入 ${completed}/${recording.batches.length} 包`,
    added ? `新增 ${added} 包` : "",
    replaced ? `更新 ${replaced} 包` : "",
    failures.length ? `失败 ${failures.length} 个：${failures.slice(0, 2).join("；")}` : ""
  ].filter(Boolean).join("；");
}

newCourseButton.addEventListener("click", async () => {
  const name = window.prompt("请输入新课程名称：", "新课程");
  if (!name?.trim()) return;
  try {
    const course = await createCourse({ name: name.trim() });
    selectedCourseId = course.id;
    selectedRecordingId = null;
    await refreshCatalog(course.id, null);
    prepareNewRecording();
    courseManagerStatus.textContent = `已创建课程“${course.name}”。`;
  } catch (error) {
    courseManagerStatus.textContent = `创建失败：${error.message}`;
  }
});

saveCourseButton.addEventListener("click", async () => {
  const course = currentCourse();
  if (!course) return;
  try {
    const updated = await updateCourse(course.id, {
      name: courseNameInput.value,
      code: courseCodeInput.value,
      term: courseTermInput.value
    });
    await refreshCatalog(updated.id, selectedRecordingId);
    courseManagerStatus.textContent = "课程信息已保存。";
  } catch (error) {
    courseManagerStatus.textContent = `保存失败：${error.message}`;
  }
});

deleteCourseButton.addEventListener("click", async () => {
  const course = currentCourse();
  if (!course) return;
  const count = catalog.recordings.filter((item) => item.courseId === course.id).length;
  if (!window.confirm(
    `确定删除课程“${course.name}”及其中 ${count} 段录像吗？字幕、任务包和译文都会从本机删除。`
  )) return;
  await deleteCourse(course.id);
  selectedCourseId = null;
  selectedRecordingId = null;
  clearTaskPanel();
  await notifyProjectUpdated();
  await refreshCatalog();
  courseManagerStatus.textContent = "课程及其录像已删除。";
});

courseSelect.addEventListener("change", async () => {
  selectedCourseId = courseSelect.value;
  const first = catalog.recordings.find((item) => item.courseId === selectedCourseId);
  if (first) await openRecording(first.id);
  else {
    selectedRecordingId = null;
    clearTaskPanel();
    renderCourseSelect();
    prepareNewRecording();
  }
});

newRecordingButton.addEventListener("click", prepareNewRecording);

recordingList.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-recording-id]");
  if (!button) return;
  const id = button.dataset.recordingId;
  const recording = catalog.recordings.find((item) => item.id === id);
  if (button.dataset.action === "rename" && recording) {
    const nextTitle = window.prompt("请输入新的录像名称：", recording.title);
    if (!nextTitle?.trim() || nextTitle.trim() === recording.title) return;
    try {
      const stored = await updateRecordingDetails(
        id,
        { title: nextTitle.trim() },
        { makeCurrent: catalog.currentRecordingId === id }
      );
      if (selectedRecordingId === id) {
        recordingTitleInput.value = stored.title;
      }
      await notifyProjectUpdated();
      await refreshCatalog(selectedCourseId, selectedRecordingId);
      courseManagerStatus.textContent =
        `录像已重命名为“${stored.title}”。`;
    } catch (error) {
      courseManagerStatus.textContent = `重命名失败：${error.message}`;
    }
    return;
  }
  if (button.dataset.action === "move" && recording) {
    const targetCourseId = button
      .closest(".recording-move-control")
      ?.querySelector("select")
      ?.value;
    const targetCourse = catalog.courses.find((item) => item.id === targetCourseId);
    const sourceCourse = catalog.courses.find((item) => item.id === recording.courseId);
    if (!targetCourse) {
      courseManagerStatus.textContent = "请先选择录像要移动到的课程。";
      return;
    }
    if (!window.confirm(
      `确认将录像“${recording.title}”从“${sourceCourse?.name || "当前课程"}”移动到“${targetCourse.name}”？`
    )) return;
    try {
      const wasSelected = selectedRecordingId === id;
      await updateRecordingDetails(
        id,
        { courseId: targetCourse.id },
        { makeCurrent: catalog.currentRecordingId === id }
      );
      if (wasSelected) {
        selectedRecordingId = null;
        clearTaskPanel();
      }
      await notifyProjectUpdated();
      await refreshCatalog(selectedCourseId, selectedRecordingId);
      courseManagerStatus.textContent =
        `已将录像“${recording.title}”移动到“${targetCourse.name}”。`;
    } catch (error) {
      courseManagerStatus.textContent = `移动失败：${error.message}`;
    }
    return;
  }
  if (button.dataset.action === "open") {
    await openRecording(id);
    document.querySelector("#ai-task-tools").scrollIntoView({
      behavior: "smooth",
      block: "start"
    });
    return;
  }
  if (button.dataset.action === "delete" && recording && window.confirm(
    `确定删除录像“${recording.title}”吗？它的时间轴、任务包和译文都会从本机删除。`
  )) {
    await deleteRecording(id);
    if (selectedRecordingId === id) {
      selectedRecordingId = null;
      clearTaskPanel();
    }
    await notifyProjectUpdated();
    await refreshCatalog(selectedCourseId, selectedRecordingId);
    courseManagerStatus.textContent = "录像已删除。";
  }
});

manualFileInput.addEventListener("change", async () => {
  const [file] = manualFileInput.files || [];
  setBusy(true);
  setSourceState("working", "正在校验官网 JSON 并计算建议包数……");
  try {
    await readManualFile(file);
  } catch (error) {
    selectedSource = null;
    setSourceState("error", error.message);
  } finally {
    manualFileInput.value = "";
    setBusy(false);
  }
});

generateTaskButton.addEventListener("click", async () => {
  if (!selectedSource) return;
  setBusy(true);
  setSourceState("working", "正在按完整句子边界生成任务包……");
  try {
    const result = await createTranslationTaskBatches(selectedSource.records, {
      originalFileName: selectedSource.originalFileName,
      sourceText: selectedSource.sourceText,
      batchCount: Number(taskBatchCount.value)
    });
    await saveGeneratedResult(result);
  } catch (error) {
    setSourceState("error", error.message);
  } finally {
    setBusy(false);
  }
});

autoFetchButton.addEventListener("click", async () => {
  setBusy(true);
  setSourceState("working", "正在读取官网附件并生成任务包……");
  try {
    const result = await buildFromAutomaticDownload();
    if (!recordingTitleInput.value.trim() || /^录像 \d+$/.test(recordingTitleInput.value.trim())) {
      recordingTitleInput.value = result.source.originalFileName.replace(/\.json$/i, "");
    }
    await saveGeneratedResult(result);
  } catch (error) {
    setSourceState("error", error.message);
  } finally {
    setBusy(false);
  }
});

taskBatchCount.addEventListener("change", () => {
  if (selectedSource) {
    setSourceState("ready", `将生成 ${taskBatchCount.value} 个任务包。`);
  }
});

batchList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-batch-index]");
  if (!button || !currentResult) return;
  const batch = currentResult.batches[Number(button.dataset.batchIndex)];
  if (batch) downloadTaskPackage(batch, button);
});

translationResultInput.addEventListener("change", async () => {
  setBusy(true);
  translationImportStatus.textContent = "正在核对 taskId、片段 ID 和中文译文……";
  try {
    await importTranslationResults(translationResultInput.files);
  } catch (error) {
    translationImportStatus.textContent = `导入失败：${error.message}`;
  } finally {
    translationResultInput.value = "";
    setBusy(false);
  }
});

saveRecordingTitleButton.addEventListener("click", async () => {
  const recording = currentRecording();
  if (!recording) return;
  try {
    const stored = await updateRecordingDetails(recording.id, {
      title: recordingTitleInput.value
    });
    await notifyProjectUpdated();
    await refreshCatalog(selectedCourseId, stored.id);
    recordingTitleInput.value = stored.title;
    translationImportStatus.textContent = "录像名称已保存。";
  } catch (error) {
    translationImportStatus.textContent = `保存失败：${error.message}`;
  }
});

deleteRecordingButton.addEventListener("click", async () => {
  const recording = currentRecording();
  if (!recording || !window.confirm(
    `确定删除录像“${recording.title}”吗？它的任务包和译文都会从本机删除。`
  )) return;
  await deleteRecording(recording.id);
  await notifyProjectUpdated();
  selectedRecordingId = null;
  clearTaskPanel();
  await refreshCatalog(selectedCourseId, null);
  prepareNewRecording();
});

clearCacheButton.addEventListener("click", async () => {
  clearCacheButton.disabled = true;
  cacheStatus.textContent = "正在清理……";
  try {
    const response = await chrome.runtime.sendMessage({ type: "ECST_CLEAR_CACHE" });
    if (!response?.ok) throw new Error(response?.error || "缓存清理失败");
    cacheCount.textContent = "0";
    cacheStatus.textContent = "译文缓存已清空，模型文件仍保留。";
  } catch (error) {
    cacheStatus.textContent = `清理失败：${error.message}`;
  } finally {
    clearCacheButton.disabled = false;
  }
});

async function initialize() {
  sourceFileWarning.hidden = location.protocol === "chrome-extension:";
  await refreshCatalog();
  const current = catalog.recordings.find(
    (item) => item.id === catalog.currentRecordingId
  );
  if (current) {
    await openRecording(current.id);
  } else {
    prepareNewRecording();
  }
  if (!Number.isInteger(sourceTabId)) {
    autoFetchButton.disabled = true;
  }
  try {
    const response = await chrome.runtime.sendMessage({ type: "ECST_GET_CACHE_INFO" });
    cacheCount.textContent = response?.ok ? String(response.count ?? 0) : "—";
  } catch {
    cacheCount.textContent = "—";
  }
}

void initialize().catch((error) => {
  setSourceState("error", `初始化失败：${error.message}`);
  courseManagerStatus.textContent = "无法读取本地课程数据。";
});
