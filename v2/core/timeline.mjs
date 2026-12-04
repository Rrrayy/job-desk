/**
 * core/timeline.mjs —— 「我现在处于求职的哪个阶段，这个阶段该投什么」。纯函数，零 IO。
 *
 * 为什么需要它：岗位池只回答「有哪些岗位」，答不了「我现在该投哪一类」。
 * 一个 2028 届的学生在 2026 年 12 月去投 2027 届秋招是白投，但投日常实习正合适——
 * 这个判断跟岗位质量无关，只跟你离毕业还有多久有关。
 *
 * 校招季的真实节奏（按毕业年份 YYYY 算）：
 *   毕业前一年 3–5 月   暑期实习（转正率高，事实上的秋招预选）
 *   毕业前一年 6–8 月   秋招提前批
 *   毕业前一年 9–11 月  秋招正式批（主战场）
 *   毕业当年   3–4 月   春招（补录）
 *   全年               日常实习（随时可投，但不是应届通道）
 */

/** 今天是哪个月，用来判断窗口开没开。 */
function monthIndex(iso) {
  const date = new Date(iso);
  return date.getFullYear() * 12 + date.getMonth();
}

/**
 * 把「离毕业还有几个月」映射成阶段。
 *
 * 区间按真实学期切，不是按「几年」大概分：
 *   0–3   大四下（3–6 月，春招）
 *   4–9   大四上（9–12 月，秋招正式批）
 *   10–16 大三下 + 暑假（2–8 月，暑期实习 / 提前批）
 *   17–21 大三上（9–1 月，日常实习）
 *   22–33 大二
 *
 * @param {{ graduationYear: number, graduationMonth?: number, today?: string }} input
 * @returns {{ code: string, label: string, yearsLeft: number, monthsLeft: number }}
 */
export function recruitPhase({ graduationYear, graduationMonth = 6, today = new Date().toISOString() }) {
  const grad = graduationYear * 12 + (graduationMonth - 1);
  const now = monthIndex(today);
  const monthsLeft = grad - now;
  const yearsLeft = monthsLeft / 12;

  if (monthsLeft < 0) return { code: 'graduated', label: '已毕业', yearsLeft, monthsLeft };
  if (monthsLeft <= 3) return { code: 'senior-spring', label: '大四下 · 春招期', yearsLeft, monthsLeft };
  if (monthsLeft <= 9) return { code: 'senior-fall', label: '大四上 · 秋招期', yearsLeft, monthsLeft };
  if (monthsLeft <= 16) return { code: 'junior-summer', label: '大三下 / 暑期 · 暑期实习与提前批', yearsLeft, monthsLeft };
  if (monthsLeft <= 21) return { code: 'junior-fall', label: '大三上 · 日常实习 + 提前准备', yearsLeft, monthsLeft };
  if (monthsLeft <= 33) return { code: 'sophomore', label: '大二 · 先补项目与日常实习', yearsLeft, monthsLeft };
  return { code: 'early', label: '低年级 · 先打基础', yearsLeft, monthsLeft };
}

/** 各阶段该投什么。`now` 是现在就投，`soon` 是即将开放，`later` 是还早。 */
const FOCUS = {
  'senior-spring': [
    { channel: 'campus', when: 'now', text: '春招补录：这是你应届生身份的最后一次校招窗口' },
    { channel: 'intern', when: 'later', text: '日常实习仍可投，但优先级低于补录' },
  ],
  'senior-fall': [
    { channel: 'campus', when: 'now', text: '秋招正式批：主战场，投递量要拉满' },
    { channel: 'intern', when: 'later', text: '日常实习只在想补一段经历时投' },
  ],
  'junior-summer': [
    { channel: 'intern', when: 'now', text: '暑期实习：转正率高，事实上的秋招预选，务必投' },
    { channel: 'campus', when: 'soon', text: '秋招提前批（毕业前一年 6–8 月开放）' },
  ],
  'junior-fall': [
    { channel: 'intern', when: 'now', text: '日常实习：现在投，为明年的暑期实习和秋招攒经历' },
    { channel: 'campus', when: 'later', text: '校招还早：提前批在毕业前一年 6 月开放' },
  ],
  sophomore: [
    { channel: 'intern', when: 'now', text: '日常实习 + 补项目：这个阶段的核心是把简历填厚' },
    { channel: 'campus', when: 'later', text: '校招还早' },
  ],
  early: [{ channel: 'intern', when: 'later', text: '先把基础课和项目做扎实，低年级不急着投' }],
  graduated: [{ channel: 'campus', when: 'now', text: '社招或补录，校招窗口基本关闭' }],
};

/** 取某个阶段该投什么。 */
export function phaseFocus(phase) {
  return FOCUS[phase?.code] ?? [];
}

/** 下一个即将打开的窗口（给「什么时候该准备」一个具体日期）。 */
export function nextWindow({ graduationYear, today = new Date().toISOString() }) {
  const now = monthIndex(today);
  const windows = [
    { label: '暑期实习', at: (graduationYear - 1) * 12 + 2, note: '毕业前一年 3 月开放，转正率高' },
    { label: '秋招提前批', at: (graduationYear - 1) * 12 + 5, note: '毕业前一年 6 月开放' },
    { label: '秋招正式批', at: (graduationYear - 1) * 12 + 8, note: '毕业前一年 9 月开放，主战场' },
    { label: '春招补录', at: graduationYear * 12 + 2, note: '毕业当年 3 月开放' },
  ];
  const upcoming = windows.filter((item) => item.at >= now).sort((a, b) => a.at - b.at)[0];
  if (!upcoming) return null;
  const year = Math.floor(upcoming.at / 12);
  const month = (upcoming.at % 12) + 1;
  return { label: upcoming.label, at: `${year}-${String(month).padStart(2, '0')}`, note: upcoming.note, monthsAway: upcoming.at - now };
}

/**
 * 这条岗位现在该不该投。
 *
 * @param {{ kind?: string, cohort?: number|null }} lead
 * @param {{ myCohort: number, phase: { code: string } }} ctx
 * @returns {{ verdict: 'now'|'later'|'no'|'unknown', reason: string }}
 */
export function channelAdvice(lead, { myCohort, phase }) {
  const kind = String(lead?.kind ?? '');
  const cohort = lead?.cohort ?? null;

  if (kind === 'intern') {
    // 日常实习对在校生全年开放；毕业之后就不算实习生了
    if (phase.code === 'graduated') return { verdict: 'no', reason: '已毕业，不能投实习' };
    return { verdict: 'now', reason: '日常实习，现在可投' };
  }

  if (kind === 'campus' || kind === '') {
    if (cohort == null) return { verdict: 'unknown', reason: '届别没写，投前先确认接不接受你这一届' };
    if (cohort < myCohort) return { verdict: 'no', reason: `${cohort} 届的岗，与你（${myCohort} 届）无关` };
    if (cohort > myCohort) return { verdict: 'no', reason: `${cohort} 届的岗，比你还晚一届` };
    // 同届：窗口开了才算现在可投
    if (phase.code === 'senior-fall' || phase.code === 'senior-spring') {
      return { verdict: 'now', reason: '你的校招季，现在可投' };
    }
    return { verdict: 'later', reason: '同届校招，但你的秋招窗口还没开（毕业前一年 9 月）' };
  }

  return { verdict: 'unknown', reason: '通道未标注' };
}