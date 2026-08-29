"use strict";

const DEFAULT_APPEARANCE = Object.freeze({
  subtitleFontSize: 28,
  englishSubtitleColor: "#f2f5ff",
  chineseSubtitleColor: "#ffffff"
});
const DEFAULT_SUBTITLE_SOURCE = "package";

const MIN_FONT_SIZE = 16;
const MAX_FONT_SIZE = 48;
const fontSizeInput = document.querySelector("#subtitle-font-size");
const fontSizeOutput = document.querySelector("#subtitle-font-size-output");
const englishColorInput = document.querySelector("#english-subtitle-color");
const chineseColorInput = document.querySelector("#chinese-subtitle-color");
const englishColorValue = document.querySelector("#english-color-value");
const chineseColorValue = document.querySelector("#chinese-color-value");
const englishPreview = document.querySelector("#english-subtitle-preview");
const chinesePreview = document.querySelector("#chinese-subtitle-preview");
const resetButton = document.querySelector("#reset-appearance-button");
const appearanceState = document.querySelector("#appearance-state");
const appearanceStatus = document.querySelector("#appearance-status");
const subtitleSourceInput = document.querySelector("#settings-subtitle-source");
const extensionStorageAvailable = Boolean(globalThis.chrome?.storage?.local);

let saveTimer = 0;

function normalizeFontSize(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return DEFAULT_APPEARANCE.subtitleFontSize;
  }
  return Math.round(Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, number)));
}

function normalizeColor(value, fallback) {
  const text = String(value || "").trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(text) ? text : fallback;
}

function normalizeSubtitleSource(value) {
  return value === "local-model" ? "local-model" : "package";
}

function getInputAppearance() {
  return {
    subtitleFontSize: normalizeFontSize(fontSizeInput.value),
    englishSubtitleColor: normalizeColor(
      englishColorInput.value,
      DEFAULT_APPEARANCE.englishSubtitleColor
    ),
    chineseSubtitleColor: normalizeColor(
      chineseColorInput.value,
      DEFAULT_APPEARANCE.chineseSubtitleColor
    )
  };
}

function renderAppearance(appearance) {
  const fontSize = normalizeFontSize(appearance.subtitleFontSize);
  const englishColor = normalizeColor(
    appearance.englishSubtitleColor,
    DEFAULT_APPEARANCE.englishSubtitleColor
  );
  const chineseColor = normalizeColor(
    appearance.chineseSubtitleColor,
    DEFAULT_APPEARANCE.chineseSubtitleColor
  );

  fontSizeInput.value = String(fontSize);
  fontSizeOutput.textContent = `${fontSize} px`;
  englishColorInput.value = englishColor;
  chineseColorInput.value = chineseColor;
  englishColorValue.textContent = englishColor.toUpperCase();
  chineseColorValue.textContent = chineseColor.toUpperCase();
  englishPreview.style.fontSize = `${fontSize}px`;
  chinesePreview.style.fontSize = `${fontSize}px`;
  englishPreview.style.color = englishColor;
  chinesePreview.style.color = chineseColor;
  if (subtitleSourceInput && appearance.subtitleSource !== undefined) {
    subtitleSourceInput.value = normalizeSubtitleSource(appearance.subtitleSource);
  }
}

function setSaveState(state, label, message = "") {
  appearanceState.dataset.state = state;
  appearanceState.textContent = label;
  appearanceStatus.textContent = message;
}

async function saveAppearance() {
  if (!extensionStorageAvailable) {
    setSaveState("error", "无法保存", "请从扩展弹窗打开本页面");
    return;
  }

  setSaveState("working", "保存中");
  try {
    await chrome.storage.local.set(getInputAppearance());
    setSaveState("ready", "已保存", "已实时应用到课程字幕");
  } catch (error) {
    setSaveState("error", "保存失败", error.message);
  }
}

function scheduleSave() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void saveAppearance();
  }, 120);
}

function handleAppearanceInput() {
  renderAppearance(getInputAppearance());
  scheduleSave();
}

fontSizeInput.addEventListener("input", handleAppearanceInput);
englishColorInput.addEventListener("input", handleAppearanceInput);
chineseColorInput.addEventListener("input", handleAppearanceInput);
subtitleSourceInput?.addEventListener("change", async () => {
  if (!extensionStorageAvailable) return;
  await chrome.storage.local.set({
    subtitleSource: normalizeSubtitleSource(subtitleSourceInput.value),
    showChinese: true,
    showEnglish: true
  });
  setSaveState("ready", "已保存", "字幕来源已同步到插件弹窗");
});

resetButton.addEventListener("click", async () => {
  renderAppearance(DEFAULT_APPEARANCE);
  await saveAppearance();
  appearanceStatus.textContent = "已恢复默认字号和颜色";
});

if (extensionStorageAvailable) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }

    const appearance = getInputAppearance();
    let changed = false;
    for (const key of Object.keys(DEFAULT_APPEARANCE)) {
      if (changes[key]) {
        appearance[key] = changes[key].newValue ?? DEFAULT_APPEARANCE[key];
        changed = true;
      }
    }
    if (changed) {
      renderAppearance(appearance);
    }
    if (changes.subtitleSource && subtitleSourceInput) {
      subtitleSourceInput.value = normalizeSubtitleSource(
        changes.subtitleSource.newValue
      );
    }
  });

  chrome.storage.local.get({
    ...DEFAULT_APPEARANCE,
    subtitleSource: DEFAULT_SUBTITLE_SOURCE
  }).then((stored) => {
    renderAppearance(stored);
    setSaveState("ready", "自动保存");
  }).catch((error) => {
    renderAppearance(DEFAULT_APPEARANCE);
    setSaveState("error", "读取失败", error.message);
  });
} else {
  renderAppearance(DEFAULT_APPEARANCE);
  for (const control of [
    fontSizeInput,
    englishColorInput,
    chineseColorInput,
    subtitleSourceInput,
    resetButton
  ]) {
    if (!control) continue;
    control.disabled = true;
  }
  setSaveState("error", "预览模式", "请从扩展弹窗打开设置页面");
}
