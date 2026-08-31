import assert from "node:assert/strict";
import test from "node:test";

import {
  createRecordingProjectFromSharePackage,
  createSubtitleSharePackage,
  getCanonicalSubtitleSegments,
  validateSubtitleSharePackage
} from "../src/subtitle-share-package.js";

const SOURCE_HASH = "a".repeat(64);

function buildRecording(overrides = {}) {
  return {
    id: "recording-1",
    courseId: "course-1",
    title: "第 1 讲 内存层次",
    segmentationVersion: "clause-v2",
    source: {
      originalFileName: "lecture.json",
      sourceFileSha256: SOURCE_HASH,
      durationMs: 60_000
    },
    timeline: [
      { id: "s0-s4", text: "Today we look at the memory hierarchy.", startMs: 0, endMs: 4_000 },
      { id: "s5-s9", text: "Registers are the fastest storage.", startMs: 4_500, endMs: 8_000 }
    ],
    batches: [],
    translationResults: {
      abc123: {
        resultPackage: {
          translations: [
            { id: "s0-s4", zh: "今天我们来看内存层次。" },
            { id: "s5-s9", zh: "寄存器是最快的存储。" }
          ]
        }
      }
    },
    ...overrides
  };
}

test("getCanonicalSubtitleSegments 把时间轴和导入译文拼成完整字幕", () => {
  const segments = getCanonicalSubtitleSegments(buildRecording());
  assert.deepEqual(segments, [
    {
      id: "s0-s4",
      startMs: 0,
      endMs: 4_000,
      en: "Today we look at the memory hierarchy.",
      zh: "今天我们来看内存层次。"
    },
    {
      id: "s5-s9",
      startMs: 4_500,
      endMs: 8_000,
      en: "Registers are the fastest storage.",
      zh: "寄存器是最快的存储。"
    }
  ]);
});

test("getCanonicalSubtitleSegments 优先使用已导入的共享字幕", () => {
  const recording = buildRecording({
    subtitleSegments: [
      { id: "shared-1", startMs: 0, endMs: 1_000, en: "Shared line.", zh: "共享的一句。" }
    ]
  });
  const segments = getCanonicalSubtitleSegments(recording);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].id, "shared-1");
});

test("导出的字幕包能通过自身校验并保留分句版本", async () => {
  const packageData = await createSubtitleSharePackage({
    recording: buildRecording(),
    course: { name: "计算机组成", code: "CZ2001", term: "AY24/25" },
    extensionVersion: "1.0.0"
  });

  assert.equal(packageData.format, "ecst-recording");
  assert.equal(packageData.recording.segmentationVersion, "clause-v2");
  assert.equal(packageData.recording.segmentCount, 2);

  const validated = await validateSubtitleSharePackage(
    JSON.parse(JSON.stringify(packageData))
  );
  assert.equal(validated.integrity.contentHash, packageData.integrity.contentHash);
  assert.equal(validated.course.code, "CZ2001");
  assert.equal(validated.segments.length, 2);
});

test("导出会拒绝尚未翻译完整的录像", async () => {
  const recording = buildRecording({ translationResults: {} });
  await assert.rejects(
    createSubtitleSharePackage({ recording }),
    /尚未完整翻译/
  );
});

test("导出会拒绝缺少原始 SHA-256 的录像", async () => {
  const recording = buildRecording({
    source: { originalFileName: "lecture.json", durationMs: 60_000 }
  });
  await assert.rejects(
    createSubtitleSharePackage({ recording }),
    /缺少有效的原始字幕 SHA-256/
  );
});

test("改动内容而不更新校验和会被识别为损坏", async () => {
  const packageData = await createSubtitleSharePackage({
    recording: buildRecording(),
    extensionVersion: "1.0.0"
  });
  const edited = JSON.parse(JSON.stringify(packageData));
  edited.segments[0].zh = "被改过的译文。";

  await assert.rejects(
    validateSubtitleSharePackage(edited),
    /与自带校验和不一致/
  );
});

test("校验会拒绝声明片段数与实际内容不符的包", async () => {
  const packageData = await createSubtitleSharePackage({
    recording: buildRecording(),
    extensionVersion: "1.0.0"
  });
  const edited = JSON.parse(JSON.stringify(packageData));
  edited.recording.segmentCount = 5;

  await assert.rejects(
    validateSubtitleSharePackage(edited),
    /片段数量与实际内容不一致/
  );
});

test("校验会拒绝格式、版本或校验信息缺失的包", async () => {
  await assert.rejects(validateSubtitleSharePackage(null), /必须是 JSON 对象/);
  await assert.rejects(
    validateSubtitleSharePackage({ format: "something-else" }),
    /不是 ECST 单段录像字幕包/
  );
  await assert.rejects(
    validateSubtitleSharePackage({ format: "ecst-recording", formatVersion: 99 }),
    /暂不支持字幕包版本/
  );

  const packageData = await createSubtitleSharePackage({
    recording: buildRecording(),
    extensionVersion: "1.0.0"
  });
  const stripped = JSON.parse(JSON.stringify(packageData));
  delete stripped.integrity;
  await assert.rejects(
    validateSubtitleSharePackage(stripped),
    /缺少有效的内容校验和/
  );
});

test("校验会拒绝明显超出录像时长的时间轴", async () => {
  const recording = buildRecording();
  recording.timeline.at(-1).endMs = 10 * 60 * 1000;
  const packageData = await createSubtitleSharePackage({
    recording,
    extensionVersion: "1.0.0"
  });
  // 导出时 durationMs 会跟随时间轴增长，这里手动缩回去模拟被改坏的包。
  const edited = JSON.parse(JSON.stringify(packageData));
  edited.recording.durationMs = 60_000;

  await assert.rejects(
    validateSubtitleSharePackage(edited),
    /超出录像时长/
  );
});

test("导入的共享包会还原成可直接播放的录像项目", async () => {
  const packageData = await validateSubtitleSharePackage(
    JSON.parse(JSON.stringify(
      await createSubtitleSharePackage({
        recording: buildRecording(),
        extensionVersion: "1.0.0"
      })
    ))
  );

  const project = createRecordingProjectFromSharePackage(
    packageData,
    "shared.json"
  );

  assert.equal(project.segmentationVersion, "clause-v2");
  assert.equal(project.source.sourceFileSha256, SOURCE_HASH);
  assert.equal(project.subtitleSegments.length, 2);
  assert.equal(project.timeline.length, 2);
  assert.equal(project.timeline[0].text, "Today we look at the memory hierarchy.");
  assert.equal(
    project.sharedPackage.contentHash,
    packageData.integrity.contentHash
  );
  // 导入后的项目必须能被后台直接当成完整字幕使用。
  assert.equal(getCanonicalSubtitleSegments(project).length, 2);
});
