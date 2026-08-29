const DATABASE_NAME = "ecst-translation-projects";
const DATABASE_VERSION = 3;
const LEGACY_STORE = "projects";
const COURSE_STORE = "courses";
const RECORDING_STORE = "recordings";
const META_STORE = "metadata";
const META_ID = "catalog";
const UNCATEGORIZED_ID = "course-uncategorized";
const MIGRATED_RECORDING_ID = "recording-migrated-current";
const SCHEMA_VERSION = 3;

let databasePromise = null;
let catalogReadyPromise = null;

const nowIso = () => new Date().toISOString();
const createId = (prefix) =>
  `${prefix}-${globalThis.crypto?.randomUUID?.() ||
    `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;

function recordingTitle(project) {
  return String(project?.source?.originalFileName || "未命名录像")
    .replace(/\.json$/i, "").trim() || "未命名录像";
}

function uncategorizedCourse(timestamp = nowIso()) {
  return {
    id: UNCATEGORIZED_ID,
    name: "未分类课程",
    code: "",
    term: "",
    createdAt: timestamp,
    updatedAt: timestamp,
    schemaVersion: SCHEMA_VERSION
  };
}

function normalizeRecording(recording, existing = null) {
  if (!recording || typeof recording !== "object") {
    throw new Error("没有可保存的录像项目");
  }
  const timestamp = nowIso();
  const { binding: ignoredExistingBinding, ...existingWithoutBinding } =
    existing || {};
  const { binding: ignoredRecordingBinding, ...recordingWithoutBinding } =
    recording;
  return {
    ...existingWithoutBinding,
    ...recordingWithoutBinding,
    id: String(recording.id || existing?.id || createId("recording")),
    courseId: String(recording.courseId || existing?.courseId || UNCATEGORIZED_ID),
    title: String(
      recording.title || existing?.title || recordingTitle(recording)
    ).trim() || "未命名录像",
    schemaVersion: SCHEMA_VERSION,
    segmentationVersion: String(
      recording.segmentationVersion ||
      existing?.segmentationVersion ||
      "sentence-v1"
    ),
    createdAt: recording.createdAt || existing?.createdAt || timestamp,
    updatedAt: timestamp
  };
}

function openDatabase() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

      request.onupgradeneeded = (event) => {
        const database = request.result;
        const transaction = request.transaction;
        if (!database.objectStoreNames.contains(LEGACY_STORE)) {
          database.createObjectStore(LEGACY_STORE, { keyPath: "id" });
        }
        if (event.oldVersion < 2) {
          const courses = database.createObjectStore(COURSE_STORE, { keyPath: "id" });
          const recordings = database.createObjectStore(RECORDING_STORE, { keyPath: "id" });
          recordings.createIndex("courseId", "courseId", { unique: false });
          const metadata = database.createObjectStore(META_STORE, { keyPath: "id" });
          const timestamp = nowIso();
          courses.put(uncategorizedCourse(timestamp));

          const legacyRequest = transaction.objectStore(LEGACY_STORE).get("current");
          legacyRequest.onsuccess = () => {
            const legacy = legacyRequest.result;
            if (legacy?.source && Array.isArray(legacy.timeline)) {
              recordings.put(normalizeRecording({
                ...legacy,
                id: MIGRATED_RECORDING_ID,
                courseId: UNCATEGORIZED_ID,
                title: recordingTitle(legacy)
              }));
              metadata.put({
                id: META_ID,
                schemaVersion: SCHEMA_VERSION,
                currentCourseId: UNCATEGORIZED_ID,
                currentRecordingId: MIGRATED_RECORDING_ID,
                migratedLegacyProjectAt: timestamp,
                updatedAt: timestamp
              });
            } else {
              metadata.put({
                id: META_ID,
                schemaVersion: SCHEMA_VERSION,
                currentCourseId: UNCATEGORIZED_ID,
                currentRecordingId: null,
                updatedAt: timestamp
              });
            }
          };
        }
        if (event.oldVersion < 3) {
          const recordings = transaction.objectStore(RECORDING_STORE);
          if (recordings.indexNames.contains("kalturaEntryId")) {
            recordings.deleteIndex("kalturaEntryId");
          }
          const cursorRequest = recordings.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const value = { ...cursor.value };
            delete value.binding;
            value.schemaVersion = SCHEMA_VERSION;
            cursor.update(value);
            cursor.continue();
          };
          const courseCursorRequest = transaction
            .objectStore(COURSE_STORE)
            .openCursor();
          courseCursorRequest.onsuccess = () => {
            const cursor = courseCursorRequest.result;
            if (!cursor) return;
            cursor.update({
              ...cursor.value,
              schemaVersion: SCHEMA_VERSION
            });
            cursor.continue();
          };
          const metadataStore = transaction.objectStore(META_STORE);
          const metadataRequest = metadataStore.get(META_ID);
          metadataRequest.onsuccess = () => {
            if (metadataRequest.result) {
              metadataStore.put({
                ...metadataRequest.result,
                schemaVersion: SCHEMA_VERSION,
                updatedAt: nowIso()
              });
            }
          };
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        databasePromise = null;
        reject(request.error || new Error("无法打开本地课程数据库"));
      };
      request.onblocked = () => {
        databasePromise = null;
        reject(new Error("本地课程数据库正在被其他页面占用，请关闭旧设置页后重试"));
      };
    });
  }
  return databasePromise;
}

async function requestResult(storeName, action) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, "readonly");
    const request = action(transaction.objectStore(storeName));
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(
      request.error || new Error("无法读取本地课程数据")
    );
  });
}

async function write(storeNames, operation) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeNames, "readwrite");
    const stores = Object.fromEntries(
      storeNames.map((name) => [name, transaction.objectStore(name)])
    );
    try {
      operation(stores);
    } catch (error) {
      transaction.abort();
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(
      transaction.error || new Error("本地课程数据读写失败")
    );
    transaction.onabort = () => reject(
      transaction.error || new Error("本地课程数据事务已中止")
    );
  });
}

async function ensureCatalogReady() {
  if (!catalogReadyPromise) {
    catalogReadyPromise = (async () => {
      const metadata = await requestResult(META_STORE, (store) => store.get(META_ID));
      if (metadata) return;
      const timestamp = nowIso();
      await write([COURSE_STORE, META_STORE], (stores) => {
        stores[COURSE_STORE].put(uncategorizedCourse(timestamp));
        stores[META_STORE].put({
          id: META_ID,
          schemaVersion: SCHEMA_VERSION,
          currentCourseId: UNCATEGORIZED_ID,
          currentRecordingId: null,
          updatedAt: timestamp
        });
      });
    })().catch((error) => {
      catalogReadyPromise = null;
      throw error;
    });
  }
  return catalogReadyPromise;
}

function sortRecent(items) {
  return [...items].sort((a, b) =>
    String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")) ||
    String(a.name || a.title || "").localeCompare(
      String(b.name || b.title || ""), "zh-CN"
    )
  );
}

export async function getCourseCatalog() {
  await ensureCatalogReady();
  const [courses, recordings, metadata] = await Promise.all([
    requestResult(COURSE_STORE, (store) => store.getAll()),
    requestResult(RECORDING_STORE, (store) => store.getAll()),
    requestResult(META_STORE, (store) => store.get(META_ID))
  ]);
  return {
    schemaVersion: SCHEMA_VERSION,
    courses: sortRecent(courses || []),
    recordings: sortRecent(recordings || []),
    currentCourseId: metadata?.currentCourseId || courses?.[0]?.id || null,
    currentRecordingId: metadata?.currentRecordingId || null
  };
}

export async function getRecording(id) {
  await ensureCatalogReady();
  return id
    ? requestResult(RECORDING_STORE, (store) => store.get(String(id)))
    : null;
}

export async function getCurrentRecording() {
  const catalog = await getCourseCatalog();
  return catalog.currentRecordingId
    ? getRecording(catalog.currentRecordingId)
    : null;
}

export async function createCourse({ name, code = "", term = "" } = {}) {
  await ensureCatalogReady();
  const timestamp = nowIso();
  const course = {
    id: createId("course"),
    name: String(name || "新课程").trim() || "新课程",
    code: String(code).trim(),
    term: String(term).trim(),
    createdAt: timestamp,
    updatedAt: timestamp,
    schemaVersion: SCHEMA_VERSION
  };
  await write([COURSE_STORE, META_STORE], (stores) => {
    stores[COURSE_STORE].put(course);
    stores[META_STORE].put({
      id: META_ID,
      schemaVersion: SCHEMA_VERSION,
      currentCourseId: course.id,
      currentRecordingId: null,
      updatedAt: timestamp
    });
  });
  return course;
}

export async function updateCourse(courseId, changes = {}) {
  await ensureCatalogReady();
  const existing = await requestResult(
    COURSE_STORE, (store) => store.get(String(courseId))
  );
  if (!existing) throw new Error("找不到要修改的课程");
  const updated = {
    ...existing,
    name: String(changes.name ?? existing.name).trim() || existing.name,
    code: String(changes.code ?? existing.code ?? "").trim(),
    term: String(changes.term ?? existing.term ?? "").trim(),
    updatedAt: nowIso()
  };
  await write([COURSE_STORE], (stores) => {
    stores[COURSE_STORE].put(updated);
  });
  return updated;
}

export async function setCurrentRecording(recordingId) {
  await ensureCatalogReady();
  const recording = recordingId ? await getRecording(recordingId) : null;
  if (recordingId && !recording) throw new Error("找不到要切换的录像");
  const timestamp = nowIso();
  await write([META_STORE], (stores) => {
    stores[META_STORE].put({
      id: META_ID,
      schemaVersion: SCHEMA_VERSION,
      currentCourseId: recording?.courseId || UNCATEGORIZED_ID,
      currentRecordingId: recording?.id || null,
      updatedAt: timestamp
    });
  });
  return recording;
}

export async function saveTranslationRecording(
  recording,
  { makeCurrent = true } = {}
) {
  await ensureCatalogReady();
  const existing = recording?.id ? await getRecording(recording.id) : null;
  const stored = normalizeRecording(recording, existing);
  const course = await requestResult(
    COURSE_STORE, (store) => store.get(stored.courseId)
  );
  if (!course) throw new Error("录像所属课程不存在");
  const names = makeCurrent
    ? [RECORDING_STORE, COURSE_STORE, META_STORE]
    : [RECORDING_STORE, COURSE_STORE];
  await write(names, (stores) => {
    stores[RECORDING_STORE].put(stored);
    stores[COURSE_STORE].put({ ...course, updatedAt: stored.updatedAt });
    if (makeCurrent) {
      stores[META_STORE].put({
        id: META_ID,
        schemaVersion: SCHEMA_VERSION,
        currentCourseId: stored.courseId,
        currentRecordingId: stored.id,
        updatedAt: stored.updatedAt
      });
    }
  });
  return stored;
}

export async function createTranslationRecording({
  courseId,
  title,
  project
}) {
  return saveTranslationRecording({
    ...project,
    id: createId("recording"),
    courseId,
    title
  });
}

export async function updateRecordingDetails(
  recordingId,
  changes = {},
  { makeCurrent = true } = {}
) {
  const existing = await getRecording(recordingId);
  if (!existing) throw new Error("找不到要修改的录像");
  return saveTranslationRecording(
    {
      ...existing,
      courseId: changes.courseId ?? existing.courseId,
      title: changes.title ?? existing.title
    },
    { makeCurrent }
  );
}

export async function deleteRecording(recordingId) {
  const catalog = await getCourseCatalog();
  const target = catalog.recordings.find((item) => item.id === recordingId);
  if (!target) return;
  const remaining = catalog.recordings.filter((item) => item.id !== recordingId);
  const next = catalog.currentRecordingId === recordingId
    ? remaining.find((item) => item.courseId === target.courseId) ||
      remaining[0] || null
    : remaining.find((item) => item.id === catalog.currentRecordingId) || null;
  const timestamp = nowIso();
  await write([RECORDING_STORE, META_STORE], (stores) => {
    stores[RECORDING_STORE].delete(recordingId);
    stores[META_STORE].put({
      id: META_ID,
      schemaVersion: SCHEMA_VERSION,
      currentCourseId: next?.courseId || target.courseId || UNCATEGORIZED_ID,
      currentRecordingId: next?.id || null,
      updatedAt: timestamp
    });
  });
}

export async function deleteCourse(courseId) {
  const catalog = await getCourseCatalog();
  if (!catalog.courses.some((item) => item.id === courseId)) return;
  const deletedIds = new Set(
    catalog.recordings
      .filter((item) => item.courseId === courseId)
      .map((item) => item.id)
  );
  const remainingCourses = catalog.courses.filter((item) => item.id !== courseId);
  const fallbackCourse = remainingCourses[0] || uncategorizedCourse();
  const remainingRecordings = catalog.recordings.filter(
    (item) => !deletedIds.has(item.id)
  );
  const current = remainingRecordings.find(
    (item) => item.id === catalog.currentRecordingId
  );
  const next = current || remainingRecordings[0] || null;
  const timestamp = nowIso();
  await write(
    [COURSE_STORE, RECORDING_STORE, META_STORE],
    (stores) => {
      stores[COURSE_STORE].delete(courseId);
      if (remainingCourses.length === 0) {
        stores[COURSE_STORE].put(fallbackCourse);
      }
      for (const id of deletedIds) stores[RECORDING_STORE].delete(id);
      stores[META_STORE].put({
        id: META_ID,
        schemaVersion: SCHEMA_VERSION,
        currentCourseId: next?.courseId || fallbackCourse.id,
        currentRecordingId: next?.id || null,
        updatedAt: timestamp
      });
    }
  );
}

// 兼容旧调用：旧的“当前项目”现在指向当前录像。
export const getCurrentTranslationProject = getCurrentRecording;

export async function saveCurrentTranslationProject(project) {
  const current = await getCurrentRecording();
  if (current) {
    return saveTranslationRecording({
      ...current,
      ...project,
      id: current.id,
      courseId: current.courseId
    });
  }
  return createTranslationRecording({
    courseId: UNCATEGORIZED_ID,
    title: recordingTitle(project),
    project
  });
}

export async function clearCurrentTranslationProject() {
  const current = await getCurrentRecording();
  if (current) await deleteRecording(current.id);
}
