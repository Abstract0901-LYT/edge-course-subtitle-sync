import assert from "node:assert/strict";
import test from "node:test";

import {
  batchSegments,
  createTranslationTaskBatches,
  segmentTranscript,
  translationTaskConstants,
  validateTranscriptRecords,
  validateTranslationResultPackage
} from "../src/translation-task-packager.js";
import { buildSentence, concatRecords } from "./helpers/transcript.js";

const lecture = concatRecords(
  buildSentence("Today we are going to look at the memory hierarchy."),
  buildSentence("Registers are the fastest storage available to the processor."),
  buildSentence("Cache sits between the registers and main memory."),
  buildSentence("Main memory is much larger but also much slower."),
  buildSentence("Finally the disk provides persistent storage for everything.")
);

test("validateTranscriptRecords 接受合法的单词时间戳", () => {
  const words = validateTranscriptRecords(lecture);
  assert.equal(words.length, lecture.length);
  assert.equal(words[0].i, 0);
  assert.equal(typeof words[0].w, "string");
});

test("validateTranscriptRecords 拒绝非数组根节点", () => {
  assert.throws(
    () => validateTranscriptRecords({ words: [] }),
    /根节点必须是数组/
  );
});

test("validateTranscriptRecords 拒绝没有任何合法单词的数组", () => {
  assert.throws(
    () => validateTranscriptRecords([{ t: "punctuation", i: 0 }]),
    /没有找到包含/
  );
});

test("validateTranscriptRecords 拒绝不连续的单词索引", () => {
  const broken = lecture.map((record, position) =>
    position === 3 ? { ...record, i: record.i + 5 } : record
  );
  assert.throws(() => validateTranscriptRecords(broken), /不连续/);
});

test("validateTranscriptRecords 拒绝倒退的开始时间", () => {
  const broken = lecture.map((record, position) =>
    position === 4 ? { ...record, s: 0, e: 10 } : record
  );
  assert.throws(() => validateTranscriptRecords(broken), /倒退/);
});

test("validateTranscriptRecords 拒绝结束早于开始的单词", () => {
  const broken = [{ t: "word", i: 0, w: "hello", s: 500, e: 100 }];
  assert.throws(() => validateTranscriptRecords(broken), /时间戳无效/);
});

test("segmentTranscript 产出连续、不重叠且覆盖全部单词的片段", () => {
  const { words, segments } = segmentTranscript(lecture);

  assert.ok(segments.length > 1, "整段讲课应该被切成多个片段");
  assert.equal(segments[0].startWordIndex, words[0].i);
  assert.equal(segments.at(-1).endWordIndex, words.at(-1).i);

  for (const [position, segment] of segments.entries()) {
    assert.ok(segment.endMs > segment.startMs, `第 ${position} 段时长必须为正`);
    assert.ok(segment.wordCount > 0);
    if (position > 0) {
      const previous = segments[position - 1];
      assert.equal(
        segment.startWordIndex,
        previous.endWordIndex + 1,
        "相邻片段之间不能漏词或重复"
      );
    }
  }
});

test("segmentTranscript 在句号处断句", () => {
  const { segments } = segmentTranscript(lecture);
  const endings = segments.filter((segment) => segment.endsSentence);
  assert.ok(endings.length > 0, "至少要有片段落在句末标点上");
  for (const segment of endings) {
    assert.match(segment.text, /[.!?]["')\]]*$/);
  }
});

test("batchSegments 按指定包数均分且保持顺序", () => {
  const { segments } = segmentTranscript(lecture);
  const batches = batchSegments(segments, { batchCount: 3 });

  assert.equal(batches.length, 3);
  assert.deepEqual(
    batches.flat().map((segment) => segment.id),
    segments.map((segment) => segment.id)
  );
  for (const batch of batches) {
    assert.ok(batch.length > 0, "每个任务包都不能为空");
  }
});

test("batchSegments 拒绝超出片段数量或超出范围的包数", () => {
  const { segments } = segmentTranscript(lecture);
  assert.throws(
    () => batchSegments(segments, { batchCount: segments.length + 1 }),
    /不能分成/
  );
  assert.throws(() => batchSegments(segments, { batchCount: 0 }), /1 至 10/);
  assert.throws(() => batchSegments(segments, { batchCount: 11 }), /1 至 10/);
  assert.throws(() => batchSegments(segments, { batchCount: 2.5 }), /1 至 10/);
});

test("createTranslationTaskBatches 在 source 上标注真实的分句版本", async () => {
  const result = await createTranslationTaskBatches(lecture, {
    originalFileName: "lecture.json",
    batchCount: 2
  });

  assert.equal(
    result.source.segmentationVersion,
    translationTaskConstants.segmentationVersion
  );
  assert.equal(result.batches.length, 2);
  assert.match(result.source.sourceFileSha256, /^[0-9a-f]{64}$/);
});

test("createTranslationTaskBatches 的任务包覆盖全部时间轴片段", async () => {
  const result = await createTranslationTaskBatches(lecture, {
    originalFileName: "lecture.json",
    batchCount: 3
  });

  const packagedIds = result.batches.flatMap((batch) =>
    batch.taskPackage.items.map((item) => item.id)
  );
  assert.deepEqual(packagedIds, result.timeline.map((segment) => segment.id));

  for (const [position, batch] of result.batches.entries()) {
    assert.equal(batch.taskPackage.packageType, "ecst-translation-task");
    assert.equal(batch.summary.batchIndex, position + 1);
    assert.equal(batch.summary.batchCount, result.batches.length);
    assert.match(batch.fileName, /\.json$/);
  }
});

test("同样的输入产生同样的 taskId，不同的输入不会碰撞", async () => {
  const options = { originalFileName: "lecture.json", batchCount: 2 };
  const first = await createTranslationTaskBatches(lecture, options);
  const second = await createTranslationTaskBatches(lecture, options);
  const other = await createTranslationTaskBatches(
    concatRecords(buildSentence("A completely different lecture opening.")),
    { originalFileName: "other.json", batchCount: 1 }
  );

  assert.deepEqual(
    first.batches.map((batch) => batch.taskPackage.taskId),
    second.batches.map((batch) => batch.taskPackage.taskId)
  );
  assert.equal(
    new Set([
      ...first.batches.map((batch) => batch.taskPackage.taskId),
      ...other.batches.map((batch) => batch.taskPackage.taskId)
    ]).size,
    first.batches.length + other.batches.length
  );
});

async function buildTaskPackage() {
  const result = await createTranslationTaskBatches(lecture, {
    originalFileName: "lecture.json",
    batchCount: 1
  });
  return result.batches[0].taskPackage;
}

function completeResultFor(taskPackage) {
  return {
    packageType: "ecst-translation-result",
    packageVersion: taskPackage.packageVersion,
    taskId: taskPackage.taskId,
    translations: taskPackage.items.map((item) => ({
      id: item.id,
      zh: `${item.id} 的中文`
    }))
  };
}

test("validateTranslationResultPackage 接受完整结果并按任务包顺序归一化", async () => {
  const taskPackage = await buildTaskPackage();
  const shuffled = completeResultFor(taskPackage);
  shuffled.translations.reverse();

  const normalized = validateTranslationResultPackage(taskPackage, shuffled);
  assert.deepEqual(
    normalized.translations.map((item) => item.id),
    taskPackage.items.map((item) => item.id)
  );
});

test("validateTranslationResultPackage 拒绝缺失的片段", async () => {
  const taskPackage = await buildTaskPackage();
  const result = completeResultFor(taskPackage);
  result.translations.pop();
  assert.throws(
    () => validateTranslationResultPackage(taskPackage, result),
    /缺少 1 个片段/
  );
});

test("validateTranslationResultPackage 拒绝重复、未知和空译文", async () => {
  const taskPackage = await buildTaskPackage();

  const duplicated = completeResultFor(taskPackage);
  duplicated.translations[1] = { ...duplicated.translations[0] };
  assert.throws(
    () => validateTranslationResultPackage(taskPackage, duplicated),
    /重复片段 ID/
  );

  const unknown = completeResultFor(taskPackage);
  unknown.translations[0] = { id: "s999-s1000", zh: "凭空多出来的一句" };
  assert.throws(
    () => validateTranslationResultPackage(taskPackage, unknown),
    /未知片段 ID/
  );

  const empty = completeResultFor(taskPackage);
  empty.translations[0] = { ...empty.translations[0], zh: "   " };
  assert.throws(
    () => validateTranslationResultPackage(taskPackage, empty),
    /中文译文为空/
  );
});

test("validateTranslationResultPackage 拒绝 taskId 或版本不匹配的结果", async () => {
  const taskPackage = await buildTaskPackage();

  const wrongTask = { ...completeResultFor(taskPackage), taskId: "0123456789abcdef" };
  assert.throws(
    () => validateTranslationResultPackage(taskPackage, wrongTask),
    /taskId 与任务包不匹配/
  );

  const wrongVersion = { ...completeResultFor(taskPackage), packageVersion: "1.0" };
  assert.throws(
    () => validateTranslationResultPackage(taskPackage, wrongVersion),
    /版本与任务包不一致/
  );

  const wrongType = { ...completeResultFor(taskPackage), packageType: "something-else" };
  assert.throws(
    () => validateTranslationResultPackage(taskPackage, wrongType),
    /不是 ECST 翻译结果包/
  );
});
