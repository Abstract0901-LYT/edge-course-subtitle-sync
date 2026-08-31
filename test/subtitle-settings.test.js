import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SUBTITLE_SETTINGS,
  MAX_SUBTITLE_FONT_SIZE,
  MIN_SUBTITLE_FONT_SIZE,
  normalizeSubtitleColor,
  normalizeSubtitleFontSize,
  normalizeSubtitleSettings,
  normalizeSubtitleSource
} from "../src/subtitle-settings.js";

test("normalizeSubtitleFontSize 把字号夹在允许范围内", () => {
  assert.equal(normalizeSubtitleFontSize(1), MIN_SUBTITLE_FONT_SIZE);
  assert.equal(normalizeSubtitleFontSize(999), MAX_SUBTITLE_FONT_SIZE);
  assert.equal(normalizeSubtitleFontSize(30), 30);
  assert.equal(normalizeSubtitleFontSize("32"), 32);
  assert.equal(normalizeSubtitleFontSize(27.4), 27);
});

test("normalizeSubtitleFontSize 对无法解析的输入回退到默认值", () => {
  for (const value of [undefined, null, "", "大一点", Number.NaN, {}]) {
    assert.equal(
      normalizeSubtitleFontSize(value),
      DEFAULT_SUBTITLE_SETTINGS.subtitleFontSize
    );
  }
});

test("normalizeSubtitleColor 只接受六位十六进制颜色", () => {
  assert.equal(normalizeSubtitleColor("#AABBCC", "#000000"), "#aabbcc");
  assert.equal(normalizeSubtitleColor("  #123456  ", "#000000"), "#123456");
  for (const value of ["#abc", "red", "rgb(0,0,0)", "#12345g", "", null]) {
    assert.equal(normalizeSubtitleColor(value, "#000000"), "#000000");
  }
});

test("normalizeSubtitleSource 只认识两种字幕来源", () => {
  assert.equal(normalizeSubtitleSource("local-model"), "local-model");
  assert.equal(normalizeSubtitleSource("package"), "package");
  for (const value of [undefined, "", "cloud", 1]) {
    assert.equal(normalizeSubtitleSource(value), "package");
  }
});

test("normalizeSubtitleSettings 只输出当前真正生效的字段", () => {
  const normalized = normalizeSubtitleSettings({
    enabled: false,
    subtitleSource: "local-model",
    subtitleFontSize: 999,
    englishSubtitleColor: "nope",
    chineseSubtitleColor: "#FFEEDD",
    showChinese: false,
    somethingElse: 1
  });

  assert.deepEqual(normalized, {
    enabled: false,
    subtitleSource: "local-model",
    subtitleFontSize: MAX_SUBTITLE_FONT_SIZE,
    englishSubtitleColor: DEFAULT_SUBTITLE_SETTINGS.englishSubtitleColor,
    chineseSubtitleColor: "#ffeedd"
  });
});

test("normalizeSubtitleSettings 缺省时等于默认设置", () => {
  assert.deepEqual(normalizeSubtitleSettings(), {
    ...DEFAULT_SUBTITLE_SETTINGS
  });
});

test("enabled 只有显式的 false 才关闭字幕", () => {
  assert.equal(normalizeSubtitleSettings({ enabled: undefined }).enabled, true);
  assert.equal(normalizeSubtitleSettings({ enabled: false }).enabled, false);
});
