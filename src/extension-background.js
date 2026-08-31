import { getRecording } from "./translation-project-store.js";
import { getCanonicalSubtitleSegments } from "./subtitle-share-package.js";
import {
  DEFAULT_SUBTITLE_SETTINGS,
  normalizeSubtitleColor,
  normalizeSubtitleFontSize,
  normalizeSubtitleSource
} from "./subtitle-settings.js";

const CACHE_STORAGE_KEY = "ecstTranslationCacheV1";
const OFFSCREEN_DOCUMENT_PATH = "dist/offscreen.html";
const MAX_CACHE_ENTRIES = 800;
const PLAYBACK_SELECTIONS_KEY = "ecstTabPlaybackSelectionsV1";
const LAST_PLAYBACK_SELECTION_KEY = "ecstLastPlaybackSelectionV1";

const translationCache = new Map();
const pendingByText = new Map();
const translationQueue = [];
let cacheLoadedPromise = null;
let processingQueue = false;
let jobSequence = 0;
let cacheGeneration = 0;
let creatingOffscreenDocument = null;
let lastRuntimeStatus = {
  state: "idle",
  message: "模型尚未启动，将在出现第一条字幕时自动准备。",
  progress: 0,
  file: "",
  lastElapsedMs: null,
  updatedAt: Date.now()
};

function normalizeText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function serializeError(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function getImportedSubtitleProject(project) {
  if (!project || !Array.isArray(project.timeline)) {
    return null;
  }

  const segments = getCanonicalSubtitleSegments(project)
    .map((segment) => ({
      id: typeof segment?.id === "string" ? segment.id : "",
      startMs: Number(segment?.startMs),
      endMs: Number(segment?.endMs),
      zh: normalizeText(segment?.zh)
    }))
    .filter((segment) =>
      segment.id &&
      Number.isFinite(segment.startMs) &&
      Number.isFinite(segment.endMs) &&
      segment.endMs > segment.startMs
    )
    .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);

  if (segments.length === 0) {
    return null;
  }

  return {
    recordingId: project.id,
    courseId: project.courseId,
    recordingTitle: project.title,
    projectUpdatedAt: project.updatedAt || "",
    originalFileName: String(project.source?.originalFileName || "课程字幕.json"),
    sourceDurationMs: Number(project.source?.durationMs) || 0,
    timelineStartMs: segments[0].startMs,
    timelineEndMs: segments.at(-1).endMs,
    segmentCount: segments.length,
    translatedSegmentCount: segments.reduce(
      (count, segment) => count + (segment.zh ? 1 : 0),
      0
    ),
    importedPackageCount: project.subtitleSegments?.length
      ? 1
      : Object.keys(project.translationResults || {}).length,
    packageCount: project.subtitleSegments?.length
      ? 1
      : Array.isArray(project.batches) ? project.batches.length : 0,
    segments
  };
}

async function getTabPlaybackSelections() {
  const stored = await chrome.storage.session.get(PLAYBACK_SELECTIONS_KEY);
  const selections = stored[PLAYBACK_SELECTIONS_KEY];
  return selections && typeof selections === "object" ? selections : {};
}

async function getTabPlaybackSelection(tabId) {
  if (!Number.isInteger(tabId)) return null;
  const selections = await getTabPlaybackSelections();
  return selections[String(tabId)] || null;
}

async function setTabPlaybackSelection(tabId, recordingId) {
  if (!Number.isInteger(tabId)) {
    throw new Error("无法确认当前课程标签页");
  }
  const recording = await getRecording(recordingId);
  if (!recording) {
    throw new Error("找不到选择的录像");
  }
  const selections = await getTabPlaybackSelections();
  const selection = {
    schemaVersion: 1,
    mode: "manual",
    courseId: recording.courseId,
    recordingId: recording.id,
    selectedAt: new Date().toISOString()
  };
  selections[String(tabId)] = selection;
  await Promise.all([
    chrome.storage.session.set({ [PLAYBACK_SELECTIONS_KEY]: selections }),
    chrome.storage.local.set({
      [LAST_PLAYBACK_SELECTION_KEY]: {
        ...selection,
        source: "manual-popup"
      },
      ecstTranslationProjectEpoch: Date.now()
    })
  ]);
  return { selection, recording };
}

async function removeTabPlaybackSelection(tabId) {
  if (!Number.isInteger(tabId)) return;
  const selections = await getTabPlaybackSelections();
  if (!selections[String(tabId)]) return;
  delete selections[String(tabId)];
  await chrome.storage.session.set({ [PLAYBACK_SELECTIONS_KEY]: selections });
}

async function clearTabPlaybackSelection(tabId) {
  await removeTabPlaybackSelection(tabId);
  await chrome.storage.local.set({ ecstTranslationProjectEpoch: Date.now() });
}

async function resolvePlaybackRecording(tabId) {
  const manualSelection = await getTabPlaybackSelection(tabId);
  if (manualSelection?.recordingId) {
    const recording = await getRecording(manualSelection.recordingId);
    if (recording) {
      return { recording, selection: manualSelection };
    }
    await removeTabPlaybackSelection(tabId);
  }
  return null;
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [offscreenUrl]
  });

  if (contexts.length > 0) {
    return;
  }

  if (!creatingOffscreenDocument) {
    creatingOffscreenDocument = chrome.offscreen.createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: ["WORKERS"],
      justification: "在扩展隐藏页面的 Worker 中运行本地 WASM 字幕翻译模型"
    }).finally(() => {
      creatingOffscreenDocument = null;
    });
  }

  await creatingOffscreenDocument;
}

async function translateInOffscreenDocument(text) {
  await ensureOffscreenDocument();
  lastRuntimeStatus = {
    ...lastRuntimeStatus,
    state: lastRuntimeStatus.state === "ready" ? "translating" : "preparing",
    message: lastRuntimeStatus.state === "ready"
      ? "正在翻译当前字幕……"
      : "正在准备本地翻译模型，首次使用可能需要一些时间……",
    updatedAt: Date.now()
  };
  const response = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "ECST_OFFSCREEN_TRANSLATE",
    text
  });

  if (!response?.ok || !response.translation) {
    lastRuntimeStatus = {
      ...lastRuntimeStatus,
      state: "error",
      message: response?.error || "隐藏翻译页面没有返回译文",
      updatedAt: Date.now()
    };
    throw new Error(response?.error || "隐藏翻译页面没有返回译文");
  }

  lastRuntimeStatus = {
    ...lastRuntimeStatus,
    state: "ready",
    message: "本地翻译模型已就绪。",
    progress: 100,
    file: "",
    lastElapsedMs: Number.isFinite(response.elapsedMs) ? response.elapsedMs : null,
    updatedAt: Date.now()
  };

  return {
    translation: response.translation,
    elapsedMs: response.elapsedMs
  };
}

async function getRuntimeStatus() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [offscreenUrl]
  });

  if (contexts.length > 0) {
    try {
      const response = await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "ECST_OFFSCREEN_GET_STATUS"
      });
      if (response?.ok && response.status) {
        lastRuntimeStatus = response.status;
      }
    } catch {
      // 隐藏页面可能正在重建；暂时返回后台最后一次观察到的状态。
    }
  }

  return {
    ...lastRuntimeStatus,
    queueLength: translationQueue.length + (processingQueue ? 1 : 0),
    pendingCount: pendingByText.size
  };
}

async function ensureCacheLoaded() {
  if (!cacheLoadedPromise) {
    cacheLoadedPromise = chrome.storage.session.get(CACHE_STORAGE_KEY).then((result) => {
      const entries = Array.isArray(result[CACHE_STORAGE_KEY])
        ? result[CACHE_STORAGE_KEY]
        : [];

      for (const entry of entries) {
        const text = normalizeText(entry?.[0]);
        const translation = normalizeText(entry?.[1]);
        if (text && translation) {
          translationCache.set(text, translation);
        }
      }
    });
  }

  return cacheLoadedPromise;
}

async function saveCache() {
  await chrome.storage.session.set({
    [CACHE_STORAGE_KEY]: Array.from(translationCache.entries())
  });
}

async function rememberTranslation(text, translation) {
  translationCache.delete(text);
  translationCache.set(text, translation);

  while (translationCache.size > MAX_CACHE_ENTRIES) {
    translationCache.delete(translationCache.keys().next().value);
  }

  await saveCache();
}

async function clearTranslationCache() {
  await ensureCacheLoaded();
  cacheGeneration += 1;
  translationCache.clear();
  await chrome.storage.session.remove(CACHE_STORAGE_KEY);
  await chrome.storage.local.set({ ecstCacheEpoch: Date.now() });
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SUBTITLE_SETTINGS);
  return {
    enabled: stored.enabled !== false,
    subtitleSource: normalizeSubtitleSource(stored.subtitleSource),
    subtitleFontSize: normalizeSubtitleFontSize(stored.subtitleFontSize),
    englishSubtitleColor: normalizeSubtitleColor(
      stored.englishSubtitleColor,
      DEFAULT_SUBTITLE_SETTINGS.englishSubtitleColor
    ),
    chineseSubtitleColor: normalizeSubtitleColor(
      stored.chineseSubtitleColor,
      DEFAULT_SUBTITLE_SETTINGS.chineseSubtitleColor
    )
  };
}

function enqueueTranslation(text, priority = "prefetch") {
  const pendingKey = `${cacheGeneration}:${text}`;
  const existingJob = pendingByText.get(pendingKey);
  if (existingJob) {
    if (priority === "current") {
      existingJob.priority = 1;
    }
    return existingJob.promise;
  }

  let resolveJob;
  let rejectJob;
  const promise = new Promise((resolve, reject) => {
    resolveJob = resolve;
    rejectJob = reject;
  });
  const job = {
    text,
    pendingKey,
    cacheGeneration,
    priority: priority === "current" ? 1 : 0,
    sequence: jobSequence++,
    promise,
    resolve: resolveJob,
    reject: rejectJob
  };

  pendingByText.set(pendingKey, job);
  translationQueue.push(job);
  void processQueue();
  return promise;
}

async function processQueue() {
  if (processingQueue) {
    return;
  }

  processingQueue = true;
  try {
    while (translationQueue.length > 0) {
      translationQueue.sort((a, b) => b.priority - a.priority || a.sequence - b.sequence);
      const job = translationQueue.shift();

      try {
        const result = await translateInOffscreenDocument(job.text);
        if (job.cacheGeneration === cacheGeneration) {
          await rememberTranslation(job.text, result.translation);
        }
        job.resolve({ ...result, cached: false });
      } catch (error) {
        job.reject(error);
      } finally {
        pendingByText.delete(job.pendingKey);
      }
    }
  } finally {
    processingQueue = false;
  }
}

async function translateWithCache(text, priority) {
  await ensureCacheLoaded();
  const cachedTranslation = translationCache.get(text);

  if (cachedTranslation) {
    translationCache.delete(text);
    translationCache.set(text, cachedTranslation);
    return {
      translation: cachedTranslation,
      elapsedMs: 0,
      cached: true
    };
  }

  return enqueueTranslation(text, priority);
}

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set(await getSettings());
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void removeTabPlaybackSelection(tabId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "offscreen") {
    return false;
  }

  const type = message?.type;

  void (async () => {
    if (type === "ECST_TRANSLATE") {
      const text = normalizeText(message.text);
      if (!text) {
        throw new Error("待翻译字幕不能为空");
      }
      const result = await translateWithCache(text, message.priority);
      sendResponse({ ok: true, ...result });
      return;
    }

    if (type === "ECST_GET_SETTINGS") {
      sendResponse({ ok: true, settings: await getSettings() });
      return;
    }

    if (type === "ECST_GET_IMPORTED_SUBTITLES") {
      const tabId = sender.tab?.id;
      const resolved = Number.isInteger(tabId)
        ? await resolvePlaybackRecording(tabId)
        : null;
      sendResponse({
        ok: true,
        project: getImportedSubtitleProject(resolved?.recording),
        selection: resolved?.selection || null,
        matchState: resolved?.recording ? "selected" : "needs-selection"
      });
      return;
    }

    if (type === "ECST_GET_TAB_PLAYBACK_SELECTION") {
      const tabId = Number(message.sourceTabId);
      const selection = await getTabPlaybackSelection(tabId);
      sendResponse({ ok: true, selection });
      return;
    }

    if (type === "ECST_SET_TAB_PLAYBACK_SELECTION") {
      const tabId = Number(message.sourceTabId);
      const result = await setTabPlaybackSelection(
        tabId,
        String(message.recordingId || "")
      );
      sendResponse({
        ok: true,
        selection: result.selection,
        recordingTitle: result.recording.title
      });
      return;
    }

    if (type === "ECST_CLEAR_TAB_PLAYBACK_SELECTION") {
      const tabId = Number(message.sourceTabId);
      await clearTabPlaybackSelection(tabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === "ECST_GET_CACHE_INFO") {
      await ensureCacheLoaded();
      sendResponse({ ok: true, count: translationCache.size });
      return;
    }

    if (type === "ECST_GET_RUNTIME_STATUS") {
      await ensureCacheLoaded();
      sendResponse({
        ok: true,
        status: await getRuntimeStatus(),
        cacheCount: translationCache.size
      });
      return;
    }

    if (type === "ECST_CLEAR_CACHE") {
      await clearTranslationCache();
      sendResponse({ ok: true, count: 0 });
      return;
    }

    if (type === "ECST_OPEN_SETTINGS") {
      // options_ui 已声明 open_in_tab，openOptionsPage 会复用已经打开的设置页。
      await chrome.runtime.openOptionsPage();
      sendResponse({ ok: true });
      return;
    }

    sendResponse({ ok: false, error: `不支持的消息类型：${type}` });
  })().catch((error) => {
    sendResponse({ ok: false, error: serializeError(error) });
  });

  return true;
});
