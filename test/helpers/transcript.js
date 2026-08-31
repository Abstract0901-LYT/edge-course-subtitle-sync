// 构造官网单词时间戳 JSON 的测试夹具。
// 每个词条形如 { t: "word", i, w, s, e }，时间单位是毫秒。

export function buildWords(spec, { startIndex = 0, startMs = 0 } = {}) {
  const records = [];
  let index = startIndex;
  let clock = startMs;

  for (const { text, durationMs = 400, gapAfterMs = 100 } of spec) {
    records.push({
      t: "word",
      i: index,
      w: text,
      s: clock,
      e: clock + durationMs
    });
    index += 1;
    clock += durationMs + gapAfterMs;
  }

  return records;
}

// 把一句英文按空格展开成等长词条，便于快速拼出较长的转录。
export function buildSentence(sentence, options = {}) {
  const words = sentence.trim().split(/\s+/);
  return buildWords(
    words.map((text, position) => ({
      text,
      durationMs: options.durationMs ?? 400,
      // 句末留一个长停顿，模拟讲课时的自然换气。
      gapAfterMs: position === words.length - 1
        ? options.sentenceGapMs ?? 1400
        : options.gapAfterMs ?? 100
    })),
    options
  );
}

export function concatRecords(...groups) {
  const records = [];
  let index = 0;
  let offsetMs = 0;

  for (const group of groups) {
    if (group.length === 0) continue;
    const groupStartMs = group[0].s;
    for (const record of group) {
      records.push({
        ...record,
        i: index,
        s: record.s - groupStartMs + offsetMs,
        e: record.e - groupStartMs + offsetMs
      });
      index += 1;
    }
    offsetMs = records.at(-1).e + 1400;
  }

  return records;
}
