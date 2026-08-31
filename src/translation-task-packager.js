const PACKAGE_VERSION = "2.0";
const SEGMENTATION_VERSION = "clause-v2";
const TARGET_BATCH_MS = 20 * 60 * 1000;
const BATCH_SEARCH_BEFORE_MS = 2 * 60 * 1000;
const BATCH_SEARCH_AFTER_MS = 2 * 60 * 1000;
const MIN_FIXED_BATCH_COUNT = 1;
const MAX_FIXED_BATCH_COUNT = 10;

const LIMITS = Object.freeze({
  minimumWords: 3,
  minimumDurationMs: 1200,
  clauseMinimumDurationMs: 4000,
  targetDurationMs: 12000,
  maximumDurationMs: 15000,
  targetWords: 25,
  maximumWords: 30,
  strongPauseMs: 1200,
  clausePauseMs: 600,
  softPauseMs: 800
});

const SHORT_FILLER_PATTERN = /^(?:okay|ok|right|so|well|alright|all\s+right)[,.!?]*$/i;
const SENTENCE_END_PATTERN = /[.!?]["')\]]*$/;
const CLAUSE_END_PATTERN = /[,;:]["')\]]*$/;
const CONTINUATION_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but",
  "by", "can", "could", "did", "do", "does", "for", "from", "had",
  "has", "have", "he", "her", "his", "i", "if", "in", "is", "it",
  "may", "might", "my", "no", "not", "of", "on", "or", "our", "shall",
  "she", "should", "than", "that", "the", "their", "these", "they",
  "this", "those", "to", "was", "we", "were", "which", "who", "will",
  "with", "would", "you", "your"
]);
const CONTINUATION_START_WORDS = new Set([
  "as", "at", "by", "for", "from", "in", "of", "on", "than", "that",
  "the", "to", "what", "which", "who", "with"
]);
const CLAUSE_START_WORDS = new Set([
  "although", "and", "because", "but", "however", "if", "or", "otherwise",
  "so", "then", "therefore", "though", "when", "whereas", "while", "yet"
]);

function normalizeFileName(name) {
  const normalized = String(name || "课程字幕.json")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return normalized || "课程字幕.json";
}

function formatTime(ms) {
  const totalSeconds = Math.max(0, Math.round(Number(ms) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}-${String(minutes).padStart(2, "0")}-${String(seconds).padStart(2, "0")}`;
  }

  return `${String(minutes).padStart(2, "0")}-${String(seconds).padStart(2, "0")}`;
}

function isWordRecord(record) {
  return record &&
    record.t === "word" &&
    Number.isInteger(record.i) &&
    typeof record.w === "string" &&
    record.w.trim() !== "" &&
    Number.isFinite(record.s) &&
    Number.isFinite(record.e);
}

export function validateTranscriptRecords(records) {
  if (!Array.isArray(records)) {
    throw new Error("官网 JSON 的根节点必须是数组");
  }

  const words = records.filter(isWordRecord).map((record) => ({
    i: record.i,
    w: record.w.trim(),
    s: Number(record.s),
    e: Number(record.e),
    t: "word"
  }));

  if (words.length === 0) {
    throw new Error("没有找到包含 i、w、s、e、t 的单词时间戳");
  }

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];

    if (word.s < 0 || word.e < word.s) {
      throw new Error(`第 ${word.i} 个单词的时间戳无效`);
    }

    if (index > 0) {
      const previous = words[index - 1];
      if (word.i !== previous.i + 1) {
        throw new Error(`单词索引在 ${previous.i} 与 ${word.i} 之间不连续`);
      }
      if (word.s < previous.s) {
        throw new Error(`第 ${word.i} 个单词的开始时间发生倒退`);
      }
    }
  }

  return words;
}

function gapAfter(words, index) {
  if (index >= words.length - 1) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, words[index + 1].s - words[index].e);
}

function normalizedWord(text) {
  return String(text).toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, "");
}

function isShortFillerSegment(words, startIndex, endIndex) {
  if (endIndex - startIndex > 2) {
    return false;
  }

  const text = words
    .slice(startIndex, endIndex + 1)
    .map((word) => word.w)
    .join(" ")
    .trim();

  return SHORT_FILLER_PATTERN.test(text);
}

function nextWordLooksLikeNewSentence(words, index) {
  const nextWord = words[index + 1]?.w || "";
  const firstLetter = nextWord.match(/[A-Za-z]/)?.[0];
  return Boolean(firstLetter && firstLetter === firstLetter.toUpperCase());
}

function selectSegmentEnd(words, startIndex) {
  let lastNaturalBoundary = -1;
  let lastFallbackBoundary = -1;

  for (let index = startIndex; index < words.length; index += 1) {
    const word = words[index];
    const wordCount = index - startIndex + 1;
    const durationMs = word.e - words[startIndex].s;
    const pauseMs = gapAfter(words, index);
    const endsSentence = SENTENCE_END_PATTERN.test(word.w);
    const endsClause = CLAUSE_END_PATTERN.test(word.w);
    const currentWord = normalizedWord(word.w);
    const nextWord = normalizedWord(words[index + 1]?.w || "");
    const incompleteBoundary = CONTINUATION_WORDS.has(currentWord);
    const continuationStart = CONTINUATION_START_WORDS.has(nextWord);
    const clauseStart = CLAUSE_START_WORDS.has(nextWord);
    const enoughContent =
      wordCount >= LIMITS.minimumWords &&
      durationMs >= LIMITS.minimumDurationMs;
    const enoughForSentence =
      wordCount >= LIMITS.minimumWords ||
      durationMs >= LIMITS.minimumDurationMs;
    const shortFiller = isShortFillerSegment(words, startIndex, index);
    const naturalClauseBoundary =
      endsClause &&
      clauseStart &&
      pauseMs >= LIMITS.clausePauseMs &&
      durationMs >= LIMITS.clauseMinimumDurationMs;
    const naturalPauseBoundary =
      pauseMs >= LIMITS.clausePauseMs &&
      !incompleteBoundary &&
      !continuationStart;

    if (
      (endsSentence && enoughForSentence) ||
      naturalClauseBoundary ||
      (enoughContent && naturalPauseBoundary)
    ) {
      lastNaturalBoundary = index;
    }

    if (
      enoughContent &&
      !incompleteBoundary &&
      (endsClause || naturalPauseBoundary)
    ) {
      lastFallbackBoundary = index;
    }

    if (endsSentence && enoughForSentence && !shortFiller) {
      return index;
    }

    if (
      pauseMs >= LIMITS.strongPauseMs &&
      enoughContent &&
      !incompleteBoundary &&
      !continuationStart &&
      (pauseMs >= 2000 || nextWordLooksLikeNewSentence(words, index)) &&
      !(shortFiller && pauseMs < 2000)
    ) {
      return index;
    }

    if (naturalClauseBoundary) {
      return index;
    }

    if (
      pauseMs >= LIMITS.softPauseMs &&
      durationMs >= LIMITS.targetDurationMs
    ) {
      return index;
    }

    if (
      (durationMs >= LIMITS.targetDurationMs || wordCount >= LIMITS.targetWords) &&
      (lastNaturalBoundary >= startIndex || lastFallbackBoundary >= startIndex)
    ) {
      return lastNaturalBoundary >= startIndex
        ? lastNaturalBoundary
        : lastFallbackBoundary;
    }

    if (durationMs >= LIMITS.maximumDurationMs || wordCount >= LIMITS.maximumWords) {
      if (lastNaturalBoundary >= startIndex) {
        return lastNaturalBoundary;
      }
      return lastFallbackBoundary >= startIndex ? lastFallbackBoundary : index;
    }
  }

  return words.length - 1;
}

function mergeUnreadablyShortRanges(words, ranges) {
  const readableRanges = [];

  for (let index = 0; index < ranges.length; index += 1) {
    const range = ranges[index];
    const durationMs = words[range.endPosition].e - words[range.startPosition].s;

    if (durationMs < 1000 && readableRanges.length > 0) {
      const previous = readableRanges.at(-1);
      const combinedWords = range.endPosition - previous.startPosition + 1;
      const combinedDurationMs = words[range.endPosition].e - words[previous.startPosition].s;

      if (
        combinedWords <= LIMITS.maximumWords &&
        combinedDurationMs <= LIMITS.maximumDurationMs
      ) {
        previous.endPosition = range.endPosition;
        continue;
      }
    }

    if (durationMs < 1000 && index < ranges.length - 1) {
      const next = ranges[index + 1];
      const combinedWords = next.endPosition - range.startPosition + 1;
      const combinedDurationMs = words[next.endPosition].e - words[range.startPosition].s;

      if (
        combinedWords <= LIMITS.maximumWords &&
        combinedDurationMs <= LIMITS.maximumDurationMs
      ) {
        next.startPosition = range.startPosition;
        continue;
      }
    }

    readableRanges.push(range);
  }

  return readableRanges;
}

export function segmentTranscript(records) {
  const words = validateTranscriptRecords(records);
  const ranges = [];
  let startPosition = 0;

  while (startPosition < words.length) {
    const endPosition = Math.max(
      startPosition,
      selectSegmentEnd(words, startPosition)
    );
    ranges.push({ startPosition, endPosition });
    startPosition = endPosition + 1;
  }

  const readableRanges = mergeUnreadablyShortRanges(words, ranges);
  const segments = readableRanges.map((range) => {
    const segmentWords = words.slice(range.startPosition, range.endPosition + 1);
    const firstWord = segmentWords[0];
    const lastWord = segmentWords.at(-1);

    return {
      id: `s${firstWord.i}-${lastWord.i}`,
      text: segmentWords.map((word) => word.w).join(" "),
      startWordIndex: firstWord.i,
      endWordIndex: lastWord.i,
      startMs: firstWord.s,
      endMs: lastWord.e,
      wordCount: segmentWords.length,
      endsSentence: SENTENCE_END_PATTERN.test(lastWord.w)
    };
  });

  return { words, segments };
}

function chooseBatchEnd(segments, startPosition) {
  const batchStartMs = segments[startPosition].startMs;
  const targetEndMs = batchStartMs + TARGET_BATCH_MS;
  const earliestEndMs = targetEndMs - BATCH_SEARCH_BEFORE_MS;
  const latestEndMs = targetEndMs + BATCH_SEARCH_AFTER_MS;
  const remainingEndMs = segments.at(-1).endMs;

  if (remainingEndMs <= latestEndMs) {
    return segments.length - 1;
  }

  const withinWindow = [];
  for (let index = startPosition; index < segments.length; index += 1) {
    const endMs = segments[index].endMs;
    if (endMs < earliestEndMs) {
      continue;
    }
    if (endMs > latestEndMs) {
      break;
    }
    withinWindow.push(index);
  }

  const sentenceCandidates = withinWindow.filter(
    (index) => segments[index].endsSentence
  );
  const candidates = sentenceCandidates.length > 0
    ? sentenceCandidates
    : withinWindow;

  if (candidates.length > 0) {
    return candidates.reduce((best, index) => {
      const distance = Math.abs(segments[index].endMs - targetEndMs);
      const bestDistance = Math.abs(segments[best].endMs - targetEndMs);
      return distance < bestDistance ? index : best;
    });
  }

  let beforeTarget = -1;
  let afterTarget = -1;

  for (let index = startPosition; index < segments.length; index += 1) {
    if (segments[index].endMs <= targetEndMs) {
      beforeTarget = index;
      continue;
    }
    afterTarget = index;
    break;
  }

  if (beforeTarget < startPosition) {
    return afterTarget >= startPosition ? afterTarget : segments.length - 1;
  }
  if (afterTarget < startPosition) {
    return beforeTarget;
  }

  const beforeDistance = targetEndMs - segments[beforeTarget].endMs;
  const afterDistance = segments[afterTarget].endMs - targetEndMs;
  return beforeDistance <= afterDistance ? beforeTarget : afterTarget;
}

function normalizeFixedBatchCount(value, segmentCount) {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  const batchCount = Number(value);
  if (
    !Number.isInteger(batchCount) ||
    batchCount < MIN_FIXED_BATCH_COUNT ||
    batchCount > MAX_FIXED_BATCH_COUNT
  ) {
    throw new Error("分包数量必须是 1 至 10 的整数");
  }
  if (batchCount > segmentCount) {
    throw new Error(`当前字幕只有 ${segmentCount} 个片段，不能分成 ${batchCount} 包`);
  }

  return batchCount;
}

function batchSegmentsByWordCount(segments, batchCount) {
  if (batchCount === 1) {
    return [segments.slice()];
  }

  const cumulativeWords = [];
  let totalWords = 0;
  for (const segment of segments) {
    totalWords += segment.wordCount;
    cumulativeWords.push(totalWords);
  }

  const batches = [];
  const idealBatchWords = totalWords / batchCount;
  const sentencePreferenceTolerance = Math.max(30, idealBatchWords * 0.12);
  let startPosition = 0;

  for (let boundaryIndex = 1; boundaryIndex < batchCount; boundaryIndex += 1) {
    const targetCumulativeWords = totalWords * boundaryIndex / batchCount;
    const remainingBatchCount = batchCount - boundaryIndex;
    const maximumEndPosition = segments.length - remainingBatchCount - 1;
    let nearestPosition = startPosition;
    let nearestDistance = Number.POSITIVE_INFINITY;
    let nearestSentencePosition = -1;
    let nearestSentenceDistance = Number.POSITIVE_INFINITY;

    for (
      let position = startPosition;
      position <= maximumEndPosition;
      position += 1
    ) {
      const distance = Math.abs(
        cumulativeWords[position] - targetCumulativeWords
      );

      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestPosition = position;
      }

      if (
        segments[position].endsSentence &&
        distance <= sentencePreferenceTolerance &&
        distance < nearestSentenceDistance
      ) {
        nearestSentenceDistance = distance;
        nearestSentencePosition = position;
      }

    }

    const endPosition = nearestSentencePosition >= startPosition
      ? nearestSentencePosition
      : nearestPosition;
    batches.push(segments.slice(startPosition, endPosition + 1));
    startPosition = endPosition + 1;
  }

  batches.push(segments.slice(startPosition));
  return batches;
}

export function batchSegments(segments, options = {}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new Error("没有可分批的字幕片段");
  }

  const fixedBatchCount = normalizeFixedBatchCount(
    options.batchCount,
    segments.length
  );
  if (fixedBatchCount !== null) {
    return batchSegmentsByWordCount(segments, fixedBatchCount);
  }

  const batches = [];
  let startPosition = 0;

  while (startPosition < segments.length) {
    const endPosition = chooseBatchEnd(segments, startPosition);
    batches.push(segments.slice(startPosition, endPosition + 1));
    startPosition = endPosition + 1;
  }

  if (batches.length > 1) {
    const finalBatch = batches.at(-1);
    const finalWordCount = finalBatch.reduce(
      (total, segment) => total + segment.wordCount,
      0
    );

    if (finalBatch.length <= 3 || finalWordCount <= 50) {
      batches[batches.length - 2].push(...finalBatch);
      batches.pop();
    }
  }

  return batches;
}

async function sha256Hex(text) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(String(text))
  );
  return Array.from(new Uint8Array(digest))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function countBatchWords(batch) {
  return batch.reduce((total, segment) => total + segment.wordCount, 0);
}

export function validateTranslationResultPackage(taskPackage, resultPackage) {
  if (!taskPackage || taskPackage.packageType !== "ecst-translation-task") {
    throw new Error("对应的原始任务包无效");
  }
  if (!resultPackage || typeof resultPackage !== "object") {
    throw new Error("翻译结果根节点必须是 JSON 对象");
  }
  if (resultPackage.packageType !== "ecst-translation-result") {
    throw new Error("文件不是 ECST 翻译结果包");
  }
  if (resultPackage.packageVersion !== taskPackage.packageVersion) {
    throw new Error("翻译结果包版本与任务包不一致");
  }
  if (resultPackage.taskId !== taskPackage.taskId) {
    throw new Error("翻译结果的 taskId 与任务包不匹配");
  }
  if (!Array.isArray(resultPackage.translations)) {
    throw new Error("翻译结果缺少 translations 数组");
  }

  const expectedIds = taskPackage.items.map((item) => item.id);
  const expectedIdSet = new Set(expectedIds);
  const translationsById = new Map();

  for (const translation of resultPackage.translations) {
    const id = typeof translation?.id === "string" ? translation.id : "";
    const zh = typeof translation?.zh === "string" ? translation.zh.trim() : "";

    if (!id || !expectedIdSet.has(id)) {
      throw new Error(`翻译结果包含未知片段 ID：${id || "（空）"}`);
    }
    if (translationsById.has(id)) {
      throw new Error(`翻译结果包含重复片段 ID：${id}`);
    }
    if (!zh) {
      throw new Error(`片段 ${id} 的中文译文为空`);
    }
    translationsById.set(id, zh);
  }

  const missingIds = expectedIds.filter((id) => !translationsById.has(id));
  if (missingIds.length > 0) {
    const preview = missingIds.slice(0, 3).join("、");
    throw new Error(
      `翻译结果缺少 ${missingIds.length} 个片段${preview ? `：${preview}` : ""}`
    );
  }

  return {
    packageType: "ecst-translation-result",
    packageVersion: taskPackage.packageVersion,
    taskId: taskPackage.taskId,
    translations: expectedIds.map((id) => ({
      id,
      zh: translationsById.get(id)
    }))
  };
}

export async function createTranslationTaskBatches(records, options = {}) {
  const originalFileName = normalizeFileName(options.originalFileName);
  const sourceText = typeof options.sourceText === "string"
    ? options.sourceText
    : JSON.stringify(records);
  const sourceFileSha256 = await sha256Hex(sourceText);
  const { words, segments } = segmentTranscript(records);
  const requestedBatchCount = normalizeFixedBatchCount(
    options.batchCount,
    segments.length
  );
  const batches = batchSegments(segments, {
    batchCount: requestedBatchCount
  });
  const results = [];

  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    const first = batch[0];
    const last = batch.at(-1);
    const items = batch.map((segment) => ({
      id: segment.id,
      text: segment.text
    }));
    const fingerprint = await sha256Hex(JSON.stringify(items));
    const taskId = (await sha256Hex(
      `${sourceFileSha256}:${index}:${first.startWordIndex}:${last.endWordIndex}:${SEGMENTATION_VERSION}:${fingerprint}`
    )).slice(0, 16);
    const taskPackage = {
      packageType: "ecst-translation-task",
      packageVersion: PACKAGE_VERSION,
      taskId,
      taskDirective:
        "按 items 顺序将每个 text 翻译为简洁自然的简体中文。只纠正结合相邻条目能够确定的语音转录乱码；老师语义完整但可能错误的说法应照实翻译。不得合并、拆分、遗漏、重排或补充事实，只返回 outputContract 规定的 JSON 对象。",
      outputContract: {
        packageType: "ecst-translation-result",
        packageVersion: PACKAGE_VERSION,
        taskId,
        translations: [
          {
            id: "原样复制对应 item 的 id",
            zh: "非空简体中文译文"
          }
        ]
      },
      source: {
        originalFileName,
        sourceFileSha256,
        batchIndex: index + 1,
        batchCount: batches.length,
        rangeStartMs: first.startMs,
        rangeEndMs: last.endMs,
        firstWordIndex: first.startWordIndex,
        lastWordIndex: last.endWordIndex,
        wordCount: countBatchWords(batch),
        segmentCount: batch.length,
        batchingMode: requestedBatchCount === null
          ? "target-duration"
          : "fixed-count-balanced-words",
        requestedBatchCount,
        segmentationVersion: SEGMENTATION_VERSION
      },
      items
    };
    const baseName = originalFileName.replace(/\.json$/i, "");
    const fileName = `${baseName}-纯翻译任务-第${String(index + 1).padStart(2, "0")}包-${formatTime(first.startMs)}至${formatTime(last.endMs)}-v2.json`;

    results.push({
      fileName,
      taskPackage,
      summary: {
        batchIndex: index + 1,
        batchCount: batches.length,
        startMs: first.startMs,
        endMs: last.endMs,
        durationMs: last.endMs - first.startMs,
        segmentCount: batch.length,
        wordCount: countBatchWords(batch),
        firstWordIndex: first.startWordIndex,
        lastWordIndex: last.endWordIndex
      }
    });
  }

  return {
    source: {
      originalFileName,
      sourceFileSha256,
      wordCount: words.length,
      segmentCount: segments.length,
      durationMs: words.at(-1).e - words[0].s,
      segmentationVersion: SEGMENTATION_VERSION,
      batchingMode: requestedBatchCount === null
        ? "target-duration"
        : "fixed-count-balanced-words",
      requestedBatchCount
    },
    timeline: segments.map((segment) => ({
      id: segment.id,
      text: segment.text,
      startMs: segment.startMs,
      endMs: segment.endMs,
      startWordIndex: segment.startWordIndex,
      endWordIndex: segment.endWordIndex
    })),
    batches: results
  };
}

export const translationTaskConstants = Object.freeze({
  packageVersion: PACKAGE_VERSION,
  segmentationVersion: SEGMENTATION_VERSION,
  targetBatchMs: TARGET_BATCH_MS,
  minFixedBatchCount: MIN_FIXED_BATCH_COUNT,
  maxFixedBatchCount: MAX_FIXED_BATCH_COUNT
});
