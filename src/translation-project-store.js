const DATABASE_NAME = "ecst-translation-projects";
const DATABASE_VERSION = 1;
const PROJECT_STORE_NAME = "projects";
const CURRENT_PROJECT_ID = "current";

let databasePromise = null;

function openDatabase() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(PROJECT_STORE_NAME)) {
          database.createObjectStore(PROJECT_STORE_NAME, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        databasePromise = null;
        reject(request.error || new Error("无法打开本地翻译项目数据库"));
      };
      request.onblocked = () => {
        databasePromise = null;
        reject(new Error("本地翻译项目数据库正在被其他页面占用"));
      };
    });
  }

  return databasePromise;
}

function runRequest(mode, operation) {
  return openDatabase().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(PROJECT_STORE_NAME, mode);
    const store = transaction.objectStore(PROJECT_STORE_NAME);
    let request;
    let requestResult = null;

    try {
      request = operation(store);
    } catch (error) {
      reject(error);
      return;
    }

    request.onsuccess = () => {
      requestResult = request.result ?? null;
    };
    request.onerror = () => reject(
      request.error || new Error("本地翻译项目读写失败")
    );
    transaction.oncomplete = () => resolve(requestResult);
    transaction.onabort = () => reject(
      transaction.error || new Error("本地翻译项目事务已中止")
    );
  }));
}

export async function getCurrentTranslationProject() {
  return runRequest("readonly", (store) => store.get(CURRENT_PROJECT_ID));
}

export async function saveCurrentTranslationProject(project) {
  if (!project || typeof project !== "object") {
    throw new Error("没有可保存的翻译项目");
  }

  const storedProject = {
    ...project,
    id: CURRENT_PROJECT_ID,
    schemaVersion: 1,
    updatedAt: new Date().toISOString()
  };
  await runRequest("readwrite", (store) => store.put(storedProject));
  return storedProject;
}

export async function clearCurrentTranslationProject() {
  await runRequest("readwrite", (store) => store.delete(CURRENT_PROJECT_ID));
}
