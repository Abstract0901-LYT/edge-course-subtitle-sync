import { initializeTranslator, translateText } from "./translator-engine.js";

function describeProgress(info) {
  const status = String(info?.status || "");

  if (status === "initiate") {
    return "正在检查模型文件……";
  }
  if (status === "download") {
    return "正在下载模型文件……";
  }
  if (status === "progress") {
    return "正在下载模型文件……";
  }
  if (status === "done") {
    return "模型文件已就绪，正在初始化……";
  }
  if (status === "ready") {
    return "翻译模型已经准备完成。";
  }

  return "正在准备本地翻译模型……";
}

function reportProgress(info) {
  const progress = Number(info?.progress);
  const loaded = Number(info?.loaded);
  const total = Number(info?.total);
  let percent = Number.isFinite(progress) ? progress : 0;

  if (String(info?.status || "") === "done") {
    percent = 100;
  }

  if (!Number.isFinite(progress) && Number.isFinite(loaded) && Number.isFinite(total) && total > 0) {
    percent = (loaded / total) * 100;
  }

  self.postMessage({
    type: "progress",
    progress: percent,
    file: String(info?.file || info?.name || ""),
    message: describeProgress(info)
  });
}

function serializeError(error) {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

self.addEventListener("message", async (event) => {
  const message = event.data ?? {};
  const id = message.id;

  try {
    if (message.type === "initialize") {
      const result = await initializeTranslator(reportProgress);
      self.postMessage({
        id,
        type: "initialized",
        fromCache: result.fromCache
      });
      return;
    }

    if (message.type === "translate") {
      const text = String(message.text || "").trim();
      if (!text) {
        throw new Error("待翻译文本不能为空");
      }

      const result = await translateText(text, reportProgress);

      self.postMessage({
        id,
        type: "translation",
        translation: result.translation,
        elapsedMs: result.elapsedMs
      });
      return;
    }

    throw new Error(`不支持的消息类型：${message.type}`);
  } catch (error) {
    self.postMessage({
      id,
      type: "error",
      error: serializeError(error)
    });
  }
});
