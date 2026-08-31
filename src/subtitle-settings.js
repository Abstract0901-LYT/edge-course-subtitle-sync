// 字幕显示设置的唯一归一化入口。
// 内容脚本、后台、弹窗和设置页都从这里读取默认值与取值范围，
// 避免同一个默认字号或颜色在多个文件里各写一份。

export const MIN_SUBTITLE_FONT_SIZE = 16;
export const MAX_SUBTITLE_FONT_SIZE = 48;

export const DEFAULT_SUBTITLE_SETTINGS = Object.freeze({
  enabled: true,
  subtitleSource: "package",
  subtitleFontSize: 28,
  englishSubtitleColor: "#f2f5ff",
  chineseSubtitleColor: "#ffffff"
});

export function normalizeSubtitleFontSize(value) {
  // 先区分“没有存过值”和“存了一个越界的数字”：null 和空字符串会被
  // Number() 转成 0，若不单独处理就会被夹到最小字号而不是回到默认值。
  if (value === null || value === undefined || value === "") {
    return DEFAULT_SUBTITLE_SETTINGS.subtitleFontSize;
  }

  const number = Number(value);
  if (!Number.isFinite(number)) {
    return DEFAULT_SUBTITLE_SETTINGS.subtitleFontSize;
  }
  return Math.round(
    Math.min(MAX_SUBTITLE_FONT_SIZE, Math.max(MIN_SUBTITLE_FONT_SIZE, number))
  );
}

export function normalizeSubtitleColor(value, fallback) {
  const text = String(value || "").trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(text) ? text : fallback;
}

export function normalizeSubtitleSource(value) {
  return value === "local-model" ? "local-model" : "package";
}

export function normalizeSubtitleSettings(candidate = {}) {
  return {
    enabled: candidate.enabled !== false,
    subtitleSource: normalizeSubtitleSource(candidate.subtitleSource),
    subtitleFontSize: normalizeSubtitleFontSize(candidate.subtitleFontSize),
    englishSubtitleColor: normalizeSubtitleColor(
      candidate.englishSubtitleColor,
      DEFAULT_SUBTITLE_SETTINGS.englishSubtitleColor
    ),
    chineseSubtitleColor: normalizeSubtitleColor(
      candidate.chineseSubtitleColor,
      DEFAULT_SUBTITLE_SETTINGS.chineseSubtitleColor
    )
  };
}
