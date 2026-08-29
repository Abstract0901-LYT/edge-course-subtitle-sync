import { getCourseCatalog } from "./translation-project-store.js";

"use strict";

const DEFAULT_SETTINGS = {
  enabled: true,
  showChinese: true,
  showEnglish: true
};

const enabledToggle = document.querySelector("#enabled-toggle");
const chineseToggle = document.querySelector("#chinese-toggle");
const englishToggle = document.querySelector("#english-toggle");
const openSettingsButton = document.querySelector("#open-settings-button");
const courseSelect = document.querySelector("#popup-course-select");
const recordingSelect = document.querySelector("#recording-select");
const recordingProgress = document.querySelector("#recording-progress");
const recordingStatus = document.querySelector("#recording-status");
const selectionState = document.querySelector("#selection-state");

let catalog = null;
let activeTabId = null;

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

function selectedRecording() {
  return catalog?.recordings.find(
    (recording) => recording.id === recordingSelect.value
  ) || null;
}

function progressText(recording) {
  if (!recording) return "选择录像后，中文字幕会立即应用到当前标签页。";
  const imported = Object.keys(recording.translationResults || {}).length;
  const total = Array.isArray(recording.batches) ? recording.batches.length : 0;
  const segments = Array.isArray(recording.timeline) ? recording.timeline.length : 0;
  return total > 0
    ? `已导入 ${imported}/${total} 包译文 · ${segments} 个字幕片段`
    : "这段录像尚未生成翻译任务";
}

function setSelectionState(state, label, message) {
  selectionState.dataset.state = state;
  selectionState.textContent = label;
  recordingStatus.textContent = message;
}

function renderCourseOptions(selectedCourseId) {
  courseSelect.replaceChildren();
  if (!catalog?.courses.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "尚无课程";
    courseSelect.append(option);
    courseSelect.disabled = true;
    return;
  }
  courseSelect.disabled = false;
  for (const course of catalog.courses) {
    const option = document.createElement("option");
    option.value = course.id;
    option.textContent = course.name;
    courseSelect.append(option);
  }
  courseSelect.value = catalog.courses.some(
    (course) => course.id === selectedCourseId
  ) ? selectedCourseId : catalog.courses[0].id;
}

function renderRecordingOptions(courseId, selectedRecordingId = "") {
  const recordings = catalog?.recordings.filter(
    (recording) => recording.courseId === courseId
  ) || [];
  recordingSelect.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = recordings.length
    ? "请选择录像"
    : "这门课程还没有录像";
  recordingSelect.append(placeholder);
  for (const recording of recordings) {
    const option = document.createElement("option");
    option.value = recording.id;
    option.textContent = recording.title;
    recordingSelect.append(option);
  }
  recordingSelect.disabled = recordings.length === 0;
  recordingSelect.value = recordings.some(
    (recording) => recording.id === selectedRecordingId
  ) ? selectedRecordingId : "";
  recordingProgress.textContent = progressText(selectedRecording());
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return Number.isInteger(tab?.id) ? tab.id : null;
}

async function getSessionSelection() {
  if (!Number.isInteger(activeTabId)) return null;
  const response = await chrome.runtime.sendMessage({
    type: "ECST_GET_TAB_PLAYBACK_SELECTION",
    sourceTabId: activeTabId
  });
  return response?.ok ? response.selection : null;
}

async function clearSessionSelection() {
  if (!Number.isInteger(activeTabId)) return;
  const response = await chrome.runtime.sendMessage({
    type: "ECST_CLEAR_TAB_PLAYBACK_SELECTION",
    sourceTabId: activeTabId
  });
  if (!response?.ok) {
    throw new Error(response?.error || "无法清除当前标签页的录像选择");
  }
}

async function loadCatalog() {
  [catalog, activeTabId] = await Promise.all([
    getCourseCatalog(),
    getActiveTabId()
  ]);
  const selection = await getSessionSelection();
  const selectedRecording = catalog.recordings.find(
    (recording) => recording.id === selection?.recordingId
  );
  if (selection?.recordingId && !selectedRecording) {
    await clearSessionSelection();
  }
  const selectedCourseId =
    selectedRecording?.courseId ||
    catalog.currentCourseId ||
    catalog.courses[0]?.id ||
    "";
  renderCourseOptions(selectedCourseId);
  renderRecordingOptions(selectedCourseId, selectedRecording?.id);
  if (selectedRecording) {
    setSelectionState(
      "ready",
      "已选择",
      `本标签页正在使用“${selectedRecording.title}”。`
    );
  } else {
    setSelectionState(
      "idle",
      "未选择",
      "请选择当前页面对应的录像。"
    );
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

courseSelect.addEventListener("change", async () => {
  try {
    await clearSessionSelection();
  } catch (error) {
    setSelectionState("error", "切换失败", error.message);
    return;
  }
  renderRecordingOptions(courseSelect.value);
  setSelectionState(
    "idle",
    "未选择",
    "请从这门课程中选择当前页面对应的录像。"
  );
});

recordingSelect.addEventListener("change", async () => {
  const recording = selectedRecording();
  recordingProgress.textContent = progressText(recording);
  if (!recording) {
    try {
      await clearSessionSelection();
      setSelectionState("idle", "未选择", "请选择当前页面对应的录像。");
    } catch (error) {
      setSelectionState("error", "清除失败", error.message);
    }
    return;
  }
  if (!Number.isInteger(activeTabId)) {
    setSelectionState("error", "无法应用", "无法确认当前标签页。");
    return;
  }
  recordingSelect.disabled = true;
  setSelectionState("working", "应用中", "正在为当前标签页加载录像字幕……");
  try {
    const response = await chrome.runtime.sendMessage({
      type: "ECST_SET_TAB_PLAYBACK_SELECTION",
      sourceTabId: activeTabId,
      recordingId: recording.id
    });
    if (!response?.ok) {
      throw new Error(response?.error || "无法保存本次会话选择");
    }
    setSelectionState(
      "ready",
      "已选择",
      `本标签页正在使用“${recording.title}”。`
    );
  } catch (error) {
    setSelectionState("error", "应用失败", error.message);
  } finally {
    recordingSelect.disabled = false;
  }
});

openSettingsButton.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({
    type: "ECST_OPEN_SETTINGS",
    sourceTabId: Number.isInteger(activeTabId) ? activeTabId : null
  });
  window.close();
});

Promise.all([loadSettings(), loadCatalog()]).catch((error) => {
  setSelectionState("error", "读取失败", `无法读取本地课程：${error.message}`);
});
