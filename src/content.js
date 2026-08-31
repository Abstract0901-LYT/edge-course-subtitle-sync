import {
  DEFAULT_SUBTITLE_SETTINGS,
  normalizeSubtitleColor,
  normalizeSubtitleFontSize,
  normalizeSubtitleSettings,
  normalizeSubtitleSource
} from "./subtitle-settings.js";

(() => {
  "use strict";

  const SCRIPT_MARKER = "data-ecst-content-script";
  const OVERLAY_ID = "ecst-subtitle-overlay";
  const HOST_CLASS = "ecst-overlay-host";
  const NATIVE_SUBTITLES_HIDDEN_CLASS = "ecst-native-subtitles-hidden";
  const ENGLISH_LANGUAGE = "en";
  const CHINESE_SUBTITLE_LEAD_MS = 500;
  const CHINESE_SUBTITLE_TRAIL_MS = 500;
  const TIMELINE_OVERRUN_TOLERANCE_MS = 2 * 60 * 1000;
  const EXTENSION_VERSION = chrome.runtime.getManifest().version;
  const TRANSLATION_STATUS_LABELS = {
    idle: "等待 AI 译文",
    translating: "本地模型翻译中",
    "local-ready": "本地模型字幕",
    ready: "AI 翻译字幕",
    missing: "当前片段暂无译文",
    mismatch: "字幕项目与视频不匹配",
    error: "中文字幕不可用"
  };

  if (document.documentElement.hasAttribute(SCRIPT_MARKER)) {
    return;
  }
  document.documentElement.setAttribute(SCRIPT_MARKER, EXTENSION_VERSION);

  let activeVideo = null;
  let activeTrack = null;
  let overlay = null;
  let statusBadge = null;
  let chineseText = null;
  let englishText = null;
  let scanScheduled = false;
  let cachedCueState = null;
  let currentImportedSegmentKey = "";
  let translationState = "idle";
  let importedBoundaryTimer = 0;
  let importedSubtitleProject = null;
  let importedSubtitleLoadError = null;
  let importedSubtitleLoadPromise = null;
  let importedSubtitleReloadRequested = false;
  let localTranslationGeneration = 0;
  let localTranslationInFlight = false;
  let localDesiredCue = { key: "", text: "" };
  let settings = { ...DEFAULT_SUBTITLE_SETTINGS };
  const observedTrackLists = new WeakSet();

  function normalizeCueText(text) {
    return String(text ?? "")
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function getTrackScore(track) {
    const language = String(track.language || "").toLowerCase();
    const label = String(track.label || "").toLowerCase();
    const isEnglish = language === ENGLISH_LANGUAGE || language.startsWith("en-") || label.includes("english");
    const isSubtitle = track.kind === "subtitles" || track.kind === "captions";

    if (!isEnglish || !isSubtitle || track.cues === null) {
      return -1;
    }

    let score = 100;
    score += track.cues.length > 0 ? 20 : 0;
    score += track.mode === "showing" || track.mode === "hidden" ? 10 : 0;
    score += language === ENGLISH_LANGUAGE ? 5 : 0;
    return score;
  }

  function findBestSubtitleTrack() {
    let best = null;

    for (const video of document.querySelectorAll("video")) {
      if (!observedTrackLists.has(video.textTracks)) {
        video.textTracks.addEventListener("addtrack", scheduleScan);
        video.textTracks.addEventListener("change", scheduleScan);
        observedTrackLists.add(video.textTracks);
      }

      for (const track of video.textTracks) {
        const score = getTrackScore(track);
        if (score >= 0 && (!best || score > best.score)) {
          best = { video, track, score };
        }
      }
    }

    return best;
  }

  function findOverlayHost(video) {
    return (
      video.closest(".playkit-player") ||
      video.closest("[class*='playkit-player']") ||
      video.parentElement
    );
  }

  function removeOverlay() {
    overlay?.remove();
    overlay = null;
    statusBadge = null;
    chineseText = null;
    englishText = null;
  }

  function syncNativeSubtitlesVisibility() {
    const shouldHide = Boolean(settings.enabled && activeVideo && activeTrack);
    document.documentElement.classList.toggle(
      NATIVE_SUBTITLES_HIDDEN_CLASS,
      shouldHide
    );
  }

  function applySubtitleAppearance() {
    if (!overlay) {
      return;
    }
    overlay.style.setProperty("--ecst-subtitle-font-size", `${settings.subtitleFontSize}px`);
    overlay.style.setProperty("--ecst-english-color", settings.englishSubtitleColor);
    overlay.style.setProperty("--ecst-chinese-color", settings.chineseSubtitleColor);
  }

  function applyTranslationState() {
    if (!statusBadge) {
      return;
    }
    statusBadge.dataset.state = translationState;
    statusBadge.textContent = TRANSLATION_STATUS_LABELS[translationState] || TRANSLATION_STATUS_LABELS.idle;
  }

  function setTranslationState(state) {
    translationState = state;
    applyTranslationState();
  }

  function ensureOverlay(video) {
    const host = findOverlayHost(video);
    if (!host) {
      return false;
    }

    if (overlay?.isConnected && overlay.parentElement === host) {
      return true;
    }

    removeOverlay();
    if (window.getComputedStyle(host).position === "static") {
      host.classList.add(HOST_CLASS);
    }

    overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.hidden = true;
    overlay.setAttribute("aria-live", "off");
    overlay.setAttribute("data-version", EXTENSION_VERSION);

    statusBadge = document.createElement("span");
    statusBadge.className = "ecst-subtitle-badge";
    applyTranslationState();

    englishText = document.createElement("span");
    englishText.className = "ecst-subtitle-line ecst-subtitle-english";

    chineseText = document.createElement("span");
    chineseText.className = "ecst-subtitle-line ecst-subtitle-chinese";

    overlay.append(statusBadge, englishText, chineseText);
    applySubtitleAppearance();
    host.appendChild(overlay);
    return true;
  }

  // activeCues 只在 cuechange 时变化，因此结果可以缓存到下一次 cuechange，
  // 让 timeupdate 和边界定时器触发的重绘不必反复拼接 cue 字符串。
  function invalidateCueState() {
    cachedCueState = null;
  }

  function getActiveCueState() {
    if (cachedCueState) {
      return cachedCueState;
    }

    const cues = Array.from(activeTrack?.activeCues || []);
    const text = cues
      .map((cue) => normalizeCueText(cue.text))
      .filter(Boolean)
      .join(" ");
    const key = cues.length > 0
      ? cues.map((cue) => `${cue.startTime}:${cue.endTime}:${normalizeCueText(cue.text)}`).join("|")
      : "";

    cachedCueState = { text, key };
    return cachedCueState;
  }

  function isImportedProjectDurationMatch(video) {
    if (!importedSubtitleProject) {
      return false;
    }

    const videoDurationMs = Number(video?.duration) * 1000;
    const timelineEndMs = Number(importedSubtitleProject.timelineEndMs);
    if (
      !Number.isFinite(videoDurationMs) ||
      videoDurationMs <= 0 ||
      !Number.isFinite(timelineEndMs) ||
      timelineEndMs <= 0
    ) {
      return true;
    }

    return timelineEndMs <= videoDurationMs + TIMELINE_OVERRUN_TOLERANCE_MS;
  }

  function getEffectiveSegmentStartMs(segments, index) {
    const segment = segments[index];
    return Math.max(0, segment.startMs - CHINESE_SUBTITLE_LEAD_MS);
  }

  function getEffectiveSegmentEndMs(segments, index) {
    const segment = segments[index];
    const extendedEndMs = segment.endMs + CHINESE_SUBTITLE_TRAIL_MS;
    const nextIndex = index + 1;

    if (nextIndex >= segments.length) {
      return extendedEndMs;
    }

    return Math.min(
      extendedEndMs,
      getEffectiveSegmentStartMs(segments, nextIndex)
    );
  }

  function findLastStartedSegmentIndex(segments, timeMs) {
    let low = 0;
    let high = segments.length - 1;
    let candidateIndex = -1;

    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (getEffectiveSegmentStartMs(segments, middle) <= timeMs) {
        candidateIndex = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }

    return candidateIndex;
  }

  function findImportedSegmentAt(timeMs) {
    const segments = importedSubtitleProject?.segments;
    if (!Array.isArray(segments) || segments.length === 0) {
      return null;
    }

    const candidateIndex = findLastStartedSegmentIndex(segments, timeMs);

    if (candidateIndex < 0) {
      return null;
    }

    const candidate = segments[candidateIndex];
    const effectiveEndMs = getEffectiveSegmentEndMs(segments, candidateIndex);
    return timeMs <= effectiveEndMs ? candidate : null;
  }

  function getNextImportedBoundaryMs(timeMs) {
    const segments = importedSubtitleProject?.segments;
    if (!Array.isArray(segments) || segments.length === 0) {
      return null;
    }

    const candidateIndex = findLastStartedSegmentIndex(segments, timeMs);
    if (candidateIndex >= 0) {
      const effectiveEndMs = getEffectiveSegmentEndMs(segments, candidateIndex);
      if (timeMs <= effectiveEndMs) {
        return effectiveEndMs + 1;
      }
    }

    const nextIndex = candidateIndex + 1;
    return nextIndex < segments.length
      ? getEffectiveSegmentStartMs(segments, nextIndex)
      : null;
  }

  function scheduleImportedBoundaryRender() {
    window.clearTimeout(importedBoundaryTimer);
    importedBoundaryTimer = 0;

    if (
      !activeVideo ||
      activeVideo.paused ||
      !importedSubtitleProject ||
      !isImportedProjectDurationMatch(activeVideo)
    ) {
      return;
    }

    const currentTimeMs = activeVideo.currentTime * 1000;
    const nextBoundaryMs = getNextImportedBoundaryMs(currentTimeMs);
    if (!Number.isFinite(nextBoundaryMs) || nextBoundaryMs <= currentTimeMs) {
      return;
    }

    const playbackRate = Number(activeVideo.playbackRate) > 0
      ? Number(activeVideo.playbackRate)
      : 1;
    const delayMs = Math.max(
      16,
      (nextBoundaryMs - currentTimeMs) / playbackRate + 16
    );

    importedBoundaryTimer = window.setTimeout(() => {
      importedBoundaryTimer = 0;
      renderActiveCues();
    }, Math.min(delayMs, 60 * 1000));
  }

  async function loadImportedSubtitles({ force = false } = {}) {
    if (importedSubtitleLoadPromise) {
      if (force) {
        importedSubtitleReloadRequested = true;
      }
      return importedSubtitleLoadPromise;
    }

    importedSubtitleLoadPromise = chrome.runtime.sendMessage({
      type: "ECST_GET_IMPORTED_SUBTITLES",
      context: {
        title: document.title,
        url: location.href,
        durationMs: Number(activeVideo?.duration) * 1000 || 0
      }
    }).then((response) => {
      if (!response?.ok) {
        throw new Error(response?.error || "后台没有返回已导入译文");
      }
      importedSubtitleProject = response.project || null;
      importedSubtitleLoadError = null;
    }).catch((error) => {
      importedSubtitleProject = null;
      importedSubtitleLoadError = error;
      console.warn("[ECST] Could not load imported subtitles.", error);
    }).finally(() => {
      importedSubtitleLoadPromise = null;
      currentImportedSegmentKey = "";
      renderActiveCues();
      if (importedSubtitleReloadRequested) {
        importedSubtitleReloadRequested = false;
        void loadImportedSubtitles();
      }
    });

    return importedSubtitleLoadPromise;
  }

  function updateOverlayVisibility() {
    if (!overlay) {
      return;
    }

    const hasVisibleLine = Boolean(
      settings.enabled &&
      (chineseText?.textContent || englishText?.textContent)
    );
    overlay.hidden = !hasVisibleLine;
  }

  function resetLocalTranslation() {
    localTranslationGeneration += 1;
    localDesiredCue = { key: "", text: "" };
  }

  async function processLocalTranslation() {
    if (
      localTranslationInFlight ||
      settings.subtitleSource !== "local-model" ||
      !localDesiredCue.key ||
      !localDesiredCue.text
    ) {
      return;
    }

    const request = { ...localDesiredCue };
    const generation = localTranslationGeneration;
    localTranslationInFlight = true;

    try {
      const response = await chrome.runtime.sendMessage({
        type: "ECST_TRANSLATE",
        text: request.text,
        priority: "current"
      });
      if (!response?.ok) {
        throw new Error(response?.error || "本地模型没有返回译文");
      }
      const stillCurrent =
        generation === localTranslationGeneration &&
        settings.subtitleSource === "local-model" &&
        localDesiredCue.key === request.key &&
        getActiveCueState().key === request.key;
      if (stillCurrent) {
        chineseText.textContent = String(response.translation || "").trim();
        setTranslationState(chineseText.textContent ? "local-ready" : "error");
        updateOverlayVisibility();
      }
    } catch (error) {
      const stillCurrent =
        generation === localTranslationGeneration &&
        settings.subtitleSource === "local-model" &&
        localDesiredCue.key === request.key &&
        getActiveCueState().key === request.key;
      if (stillCurrent) {
        chineseText.textContent = "";
        setTranslationState("error");
        updateOverlayVisibility();
        console.warn("[ECST] Local subtitle translation failed.", error);
      }
    } finally {
      localTranslationInFlight = false;
      if (
        settings.subtitleSource === "local-model" &&
        localDesiredCue.key &&
        (
          localDesiredCue.key !== request.key ||
          generation !== localTranslationGeneration
        )
      ) {
        void processLocalTranslation();
      }
    }
  }

  function renderLocalModelCue(cue) {
    window.clearTimeout(importedBoundaryTimer);
    importedBoundaryTimer = 0;
    currentImportedSegmentKey = "";

    if (!settings.enabled) {
      if (localDesiredCue.key) {
        resetLocalTranslation();
      }
      chineseText.textContent = "";
      setTranslationState("idle");
      return;
    }

    if (!cue.key || !cue.text) {
      if (localDesiredCue.key) {
        resetLocalTranslation();
      }
      chineseText.textContent = "";
      setTranslationState("idle");
      return;
    }

    if (localDesiredCue.key !== cue.key || localDesiredCue.text !== cue.text) {
      localTranslationGeneration += 1;
      localDesiredCue = { key: cue.key, text: cue.text };
      chineseText.textContent = "";
      setTranslationState("translating");
      void processLocalTranslation();
    }
  }

  function renderActiveCues() {
    if (!activeVideo || !activeTrack || !ensureOverlay(activeVideo)) {
      return;
    }

    const cue = getActiveCueState();
    if (settings.subtitleSource === "local-model") {
      renderLocalModelCue(cue);
      englishText.textContent = settings.enabled ? cue.text : "";
      updateOverlayVisibility();
      return;
    }

    const durationMatches = isImportedProjectDurationMatch(activeVideo);
    const segment = importedSubtitleProject && durationMatches
      ? findImportedSegmentAt(Math.max(0, activeVideo.currentTime * 1000))
      : null;
    let nextTranslationState = "idle";

    if (importedSubtitleLoadError) {
      nextTranslationState = "error";
    } else if (importedSubtitleProject && !durationMatches) {
      nextTranslationState = "mismatch";
    } else if (segment?.zh) {
      nextTranslationState = "ready";
    } else if (segment) {
      nextTranslationState = "missing";
    } else if (importedSubtitleProject) {
      nextTranslationState = "ready";
    }

    const importedSegmentKey = [
      nextTranslationState,
      segment?.id || "",
      segment?.zh || ""
    ].join(":");

    if (importedSegmentKey !== currentImportedSegmentKey) {
      currentImportedSegmentKey = importedSegmentKey;
      chineseText.textContent = segment?.zh || "";
      setTranslationState(nextTranslationState);
    }

    englishText.textContent = settings.enabled ? cue.text : "";
    updateOverlayVisibility();
    scheduleImportedBoundaryRender();
  }

  function handleCueChange() {
    invalidateCueState();
    renderActiveCues();
  }

  function detachTrack() {
    if (activeTrack) {
      activeTrack.removeEventListener("cuechange", handleCueChange);
    }
    if (activeVideo) {
      activeVideo.removeEventListener("seeked", renderActiveCues);
      activeVideo.removeEventListener("timeupdate", renderActiveCues);
      activeVideo.removeEventListener("loadedmetadata", renderActiveCues);
      activeVideo.removeEventListener("durationchange", renderActiveCues);
      activeVideo.removeEventListener("play", renderActiveCues);
      activeVideo.removeEventListener("pause", renderActiveCues);
      activeVideo.removeEventListener("ratechange", renderActiveCues);
    }

    window.clearTimeout(importedBoundaryTimer);
    importedBoundaryTimer = 0;
    resetLocalTranslation();
    invalidateCueState();
    currentImportedSegmentKey = "";
    translationState = "idle";
    activeTrack = null;
    activeVideo = null;
    syncNativeSubtitlesVisibility();
    removeOverlay();
  }

  function attachTrack(video, track) {
    detachTrack();
    activeVideo = video;
    activeTrack = track;
    invalidateCueState();
    syncNativeSubtitlesVisibility();

    track.addEventListener("cuechange", handleCueChange);
    video.addEventListener("seeked", renderActiveCues);
    video.addEventListener("timeupdate", renderActiveCues);
    video.addEventListener("loadedmetadata", renderActiveCues);
    video.addEventListener("durationchange", renderActiveCues);
    video.addEventListener("play", renderActiveCues);
    video.addEventListener("pause", renderActiveCues);
    video.addEventListener("ratechange", renderActiveCues);

    renderActiveCues();
    console.info("[ECST] Attached bilingual subtitles to the English track.", {
      label: track.label,
      language: track.language,
      kind: track.kind,
      cueCount: track.cues?.length ?? 0
    });
  }

  function scanForTrack() {
    scanScheduled = false;

    if (activeVideo && activeTrack && document.contains(activeVideo) && activeTrack.cues !== null) {
      renderActiveCues();
      return;
    }

    const candidate = findBestSubtitleTrack();
    if (candidate) {
      attachTrack(candidate.video, candidate.track);
    } else {
      detachTrack();
    }
  }

  function scheduleScan() {
    if (scanScheduled) {
      return;
    }

    scanScheduled = true;
    window.setTimeout(scanForTrack, 100);
  }

  async function loadSettings() {
    try {
      const response = await chrome.runtime.sendMessage({ type: "ECST_GET_SETTINGS" });
      if (response?.ok) {
        settings = normalizeSubtitleSettings(response.settings);
      }
    } catch (error) {
      console.warn("[ECST] Could not load subtitle settings; using defaults.", error);
    }
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }

    if (changes.ecstTranslationProjectEpoch) {
      void loadImportedSubtitles({ force: true });
    }

    let changed = false;
    if (changes.enabled) {
      settings.enabled = changes.enabled.newValue !== false;
      changed = true;
    }
    if (changes.subtitleFontSize) {
      settings.subtitleFontSize = normalizeSubtitleFontSize(
        changes.subtitleFontSize.newValue
      );
      changed = true;
    }
    if (changes.englishSubtitleColor) {
      settings.englishSubtitleColor = normalizeSubtitleColor(
        changes.englishSubtitleColor.newValue,
        DEFAULT_SUBTITLE_SETTINGS.englishSubtitleColor
      );
      changed = true;
    }
    if (changes.chineseSubtitleColor) {
      settings.chineseSubtitleColor = normalizeSubtitleColor(
        changes.chineseSubtitleColor.newValue,
        DEFAULT_SUBTITLE_SETTINGS.chineseSubtitleColor
      );
      changed = true;
    }
    if (changes.subtitleSource) {
      settings.subtitleSource = normalizeSubtitleSource(
        changes.subtitleSource.newValue
      );
      resetLocalTranslation();
      changed = true;
    }

    if (changed) {
      applySubtitleAppearance();
      syncNativeSubtitlesVisibility();
      currentImportedSegmentKey = "";
      renderActiveCues();
    }
  });

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      void loadImportedSubtitles();
    }
    scheduleScan();
  });
  window.addEventListener("pageshow", () => {
    void loadImportedSubtitles();
    scheduleScan();
  });
  void Promise.all([loadSettings(), loadImportedSubtitles()]).finally(scheduleScan);
})();
