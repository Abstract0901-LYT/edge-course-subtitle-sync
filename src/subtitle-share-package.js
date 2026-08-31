export const SUBTITLE_SHARE_FORMAT = "ecst-recording";
export const SUBTITLE_SHARE_FORMAT_VERSION = 1;

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function translationsBySegmentId(recording) {
  const translations = new Map();
  for (const importedResult of Object.values(recording.translationResults || {})) {
    for (const item of importedResult?.resultPackage?.translations || []) {
      const id = String(item?.id || "");
      const zh = normalizeText(item?.zh);
      if (id && zh) translations.set(id, zh);
    }
  }
  return translations;
}

export function getCanonicalSubtitleSegments(recording) {
  if (Array.isArray(recording?.subtitleSegments) && recording.subtitleSegments.length > 0) {
    return recording.subtitleSegments.map((segment) => ({
      id: String(segment.id || ""),
      startMs: Number(segment.startMs),
      endMs: Number(segment.endMs),
      en: normalizeText(segment.en),
      zh: normalizeText(segment.zh)
    }));
  }

  const translations = translationsBySegmentId(recording || {});
  return (recording?.timeline || []).map((segment) => ({
    id: String(segment?.id || ""),
    startMs: Number(segment?.startMs),
    endMs: Number(segment?.endMs),
    en: normalizeText(segment?.text),
    zh: translations.get(String(segment?.id || "")) || ""
  }));
}

function validateSegments(segments, { requireComplete = true } = {}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new Error("字幕包没有可用的字幕片段");
  }
  const ids = new Set();
  let previousStartMs = -1;
  let missingTranslationCount = 0;

  segments.forEach((segment, index) => {
    if (!segment.id) throw new Error(`第 ${index + 1} 段缺少片段 ID`);
    if (ids.has(segment.id)) throw new Error(`片段 ID 重复：${segment.id}`);
    ids.add(segment.id);
    if (
      !Number.isFinite(segment.startMs) ||
      !Number.isFinite(segment.endMs) ||
      segment.startMs < 0 ||
      segment.endMs <= segment.startMs
    ) {
      throw new Error(`第 ${index + 1} 段时间戳无效`);
    }
    if (segment.startMs < previousStartMs) {
      throw new Error(`第 ${index + 1} 段时间戳顺序错误`);
    }
    previousStartMs = segment.startMs;
    if (!segment.en) throw new Error(`第 ${index + 1} 段缺少英文字幕`);
    if (!segment.zh) missingTranslationCount += 1;
  });

  if (requireComplete && missingTranslationCount > 0) {
    throw new Error(
      `录像尚未完整翻译：仍有 ${missingTranslationCount}/${segments.length} 个字幕片段缺少中文`
    );
  }
  return { missingTranslationCount };
}

function packageContent(candidate) {
  return {
    format: candidate.format,
    formatVersion: candidate.formatVersion,
    exportedAt: candidate.exportedAt,
    exporter: candidate.exporter,
    course: candidate.course,
    recording: candidate.recording,
    segments: candidate.segments
  };
}

export async function createSubtitleSharePackage({
  recording,
  course = null,
  extensionVersion = ""
}) {
  const segments = getCanonicalSubtitleSegments(recording);
  validateSegments(segments);
  const sourceHash = String(recording?.source?.sourceFileSha256 || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sourceHash)) {
    throw new Error("录像缺少有效的原始字幕 SHA-256，无法生成可校验共享包");
  }
  const durationMs = Math.max(
    Number(recording?.source?.durationMs) || 0,
    segments.at(-1)?.endMs || 0
  );
  const candidate = {
    format: SUBTITLE_SHARE_FORMAT,
    formatVersion: SUBTITLE_SHARE_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    exporter: {
      name: "Edge Course Subtitle Sync",
      version: String(extensionVersion || "")
    },
    course: course ? {
      name: normalizeText(course.name),
      code: normalizeText(course.code),
      term: normalizeText(course.term)
    } : null,
    recording: {
      title: normalizeText(recording.title) || "未命名录像",
      durationMs,
      sourceFileSha256: sourceHash,
      segmentationVersion: String(
        recording.segmentationVersion || "sentence-v1"
      ),
      segmentCount: segments.length
    },
    segments
  };
  return {
    ...candidate,
    // 这是内容校验和，不是签名：它能发现传输或保存过程中的损坏，
    // 但无法证明字幕包的来源，改动内容后重新计算即可通过校验。
    integrity: {
      algorithm: "SHA-256",
      contentHash: await sha256Hex(stableStringify(packageContent(candidate)))
    }
  };
}

export async function validateSubtitleSharePackage(candidate) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("共享字幕包必须是 JSON 对象");
  }
  if (candidate.format !== SUBTITLE_SHARE_FORMAT) {
    throw new Error("不是 ECST 单段录像字幕包");
  }
  if (candidate.formatVersion !== SUBTITLE_SHARE_FORMAT_VERSION) {
    throw new Error(`暂不支持字幕包版本：${candidate.formatVersion}`);
  }
  const title = normalizeText(candidate.recording?.title);
  const durationMs = Number(candidate.recording?.durationMs);
  const sourceHash = String(
    candidate.recording?.sourceFileSha256 || ""
  ).toLowerCase();
  if (!title) throw new Error("字幕包缺少录像名称");
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error("字幕包录像时长无效");
  }
  if (!/^[0-9a-f]{64}$/.test(sourceHash)) {
    throw new Error("字幕包缺少有效的原始字幕 SHA-256");
  }

  const segments = (candidate.segments || []).map((segment) => ({
    id: String(segment?.id || ""),
    startMs: Number(segment?.startMs),
    endMs: Number(segment?.endMs),
    en: normalizeText(segment?.en),
    zh: normalizeText(segment?.zh)
  }));
  validateSegments(segments);
  if (Number(candidate.recording?.segmentCount) !== segments.length) {
    throw new Error("字幕包声明的片段数量与实际内容不一致");
  }
  if (segments.at(-1).endMs > durationMs + 2 * 60 * 1000) {
    throw new Error("字幕时间轴明显超出录像时长");
  }
  if (
    candidate.integrity?.algorithm !== "SHA-256" ||
    !/^[0-9a-f]{64}$/i.test(String(candidate.integrity?.contentHash || ""))
  ) {
    throw new Error("字幕包缺少有效的内容校验和");
  }
  const actualHash = await sha256Hex(
    stableStringify(packageContent(candidate))
  );
  if (actualHash !== String(candidate.integrity.contentHash).toLowerCase()) {
    throw new Error("字幕包内容与自带校验和不一致，文件很可能在传输或保存过程中损坏");
  }

  return {
    format: SUBTITLE_SHARE_FORMAT,
    formatVersion: SUBTITLE_SHARE_FORMAT_VERSION,
    exportedAt: String(candidate.exportedAt || ""),
    exporter: {
      name: normalizeText(candidate.exporter?.name),
      version: normalizeText(candidate.exporter?.version)
    },
    course: candidate.course ? {
      name: normalizeText(candidate.course.name),
      code: normalizeText(candidate.course.code),
      term: normalizeText(candidate.course.term)
    } : null,
    recording: {
      title,
      durationMs,
      sourceFileSha256: sourceHash,
      segmentationVersion: String(
        candidate.recording?.segmentationVersion || "sentence-v1"
      ),
      segmentCount: segments.length
    },
    segments,
    integrity: {
      algorithm: "SHA-256",
      contentHash: actualHash
    }
  };
}

export function createRecordingProjectFromSharePackage(packageData, fileName) {
  const importedAt = new Date().toISOString();
  return {
    createdAt: importedAt,
    segmentationVersion: packageData.recording.segmentationVersion,
    source: {
      originalFileName: String(fileName || "共享字幕包.json"),
      sourceFileSha256: packageData.recording.sourceFileSha256,
      wordCount: packageData.segments.reduce(
        (count, segment) => count + segment.en.split(/\s+/).filter(Boolean).length,
        0
      ),
      segmentCount: packageData.segments.length,
      durationMs: packageData.recording.durationMs,
      batchingMode: "shared-subtitle-package",
      requestedBatchCount: 0
    },
    timeline: packageData.segments.map((segment) => ({
      id: segment.id,
      text: segment.en,
      startMs: segment.startMs,
      endMs: segment.endMs,
      startWordIndex: null,
      endWordIndex: null
    })),
    subtitleSegments: packageData.segments,
    batches: [],
    translationResults: {},
    sharedPackage: {
      formatVersion: packageData.formatVersion,
      contentHash: packageData.integrity.contentHash,
      exportedAt: packageData.exportedAt,
      importedAt,
      exporter: packageData.exporter
    }
  };
}
