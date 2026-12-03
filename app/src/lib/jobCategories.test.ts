/**
 * jobCategories —— 四维分类纯函数层的单测。
 *
 * 守的口径：
 * 1. 方向判定从特殊到一般（AI 优先于后端），短英文词不吞别的单词；
 * 2. 通道判定三层兜底、unknown 绝不误分进校招/实习；
 * 3. 城市多值串逐个计数、按数量降序；公司分组按名排序。
 */

import { describe, expect, it } from 'vitest';
import type { JobLead } from './jobFeed';
import {
  classifyJob,
  classifyKind,
  countByCategory,
  countByCity,
  countByKind,
  groupByCompany,
  JOB_CATEGORY_LABEL,
  type JobCategory,
} from './jobCategories';

function lead(overrides: Partial<JobLead> = {}): JobLead {
  return {
    company: '星环科技',
    jobTitle: '软件开发工程师',
    city: '上海市',
    salary: '18-26K/月',
    url: 'https://example.com/jobs/1',
    channel: '官网',
    discoveredAt: '2026-12-03',
    kind: '',
    ...overrides,
  };
}

describe('classifyJob · 岗位方向', () => {
  it('★ 10 个典型标题：每个方向都能一眼归对', () => {
    expect(classifyJob('AI Agent 算法工程师')).toBe('ai');
    expect(classifyJob('Java 后端开发工程师')).toBe('backend');
    expect(classifyJob('前端开发工程师')).toBe('frontend');
    expect(classifyJob('数据分析实习生')).toBe('data');
    expect(classifyJob('测试开发工程师')).toBe('qa');
    expect(classifyJob('产品经理（增长方向）')).toBe('product');
    expect(classifyJob('用户运营')).toBe('ops');
    expect(classifyJob('UI 设计师')).toBe('design');
    expect(classifyJob('行政助理')).toBe('other');
    // 大小写混合：英文关键词统一按小写比对
    expect(classifyJob('LLM Algorithm Engineer')).toBe('ai');
  });

  it('★ 优先级从特殊到一般：「AI 平台后端开发」先中 AI，不被后端吃掉', () => {
    expect(classifyJob('AI 平台后端开发工程师')).toBe('ai');
    expect(classifyJob('大模型应用开发（Java）')).toBe('ai');
  });

  it('★ 短英文词按独立 token 匹配：go 不吞 golang，ai/cv/bi 不吞别的英文单词', () => {
    expect(classifyJob('Golang 开发工程师')).toBe('backend'); // golang 命中，而不是靠 go
    expect(classifyJob('Go 开发工程师')).toBe('backend'); // 独立 go 命中
    // 'machine' 里有 'ai'？——按 token 边界不该命中；真正命中的是别处也没有就归 other
    expect(classifyJob('Domain Consultant')).toBe('other');
    expect(classifyJob('Candidate Experience 专员')).toBe('other');
  });

  it('/ 分隔的多方向标题命中任一即可（按优先级取第一个）', () => {
    expect(classifyJob('后端/前端开发工程师')).toBe('backend');
    expect(classifyJob('前端/小程序开发')).toBe('frontend');
  });

  it('★ 空标题与乱标题都归 other，不抛错', () => {
    expect(classifyJob('')).toBe('other');
    expect(classifyJob('【急招】')).toBe('other');
  });
});

describe('classifyKind · 校招 / 实习', () => {
  it('★ 结构化 kind 优先：feed 给了 intern/campus 就不再看渠道和标题', () => {
    // 标题像校招、渠道像实习，但结构化 kind 说了算
    expect(classifyKind(lead({ kind: 'campus', channel: '实习僧', jobTitle: '暑期实习生' }))).toBe('campus');
    expect(classifyKind(lead({ kind: 'intern', channel: '北森', jobTitle: '27届校招-后端' }))).toBe('intern');
  });

  it('★ 渠道兜底：实习僧/美团 → 实习，Moka/北森 → 校招（结构化 kind 为空时）', () => {
    expect(classifyKind(lead({ kind: '', channel: '实习僧', jobTitle: '开发工程师' }))).toBe('intern');
    expect(classifyKind(lead({ kind: '', channel: '美团', jobTitle: '开发工程师' }))).toBe('intern');
    expect(classifyKind(lead({ kind: '', channel: 'Moka', jobTitle: '开发工程师' }))).toBe('campus');
    expect(classifyKind(lead({ kind: '', channel: '北森', jobTitle: '开发工程师' }))).toBe('campus');
  });

  it('★ 标题兜底：实习/intern → 实习；校招/应届/届/管培 → 校招', () => {
    expect(classifyKind(lead({ kind: '', channel: '官网', jobTitle: '暑期实习生-前端' }))).toBe('intern');
    expect(classifyKind(lead({ kind: '', channel: '官网', jobTitle: 'Backend Intern' }))).toBe('intern');
    expect(classifyKind(lead({ kind: '', channel: '官网', jobTitle: '27届校招-后端' }))).toBe('campus');
    expect(classifyKind(lead({ kind: '', channel: '官网', jobTitle: '管培生（技术方向）' }))).toBe('campus');
    expect(classifyKind(lead({ kind: '', channel: '官网', jobTitle: '应届Java开发' }))).toBe('campus');
  });

  it('★ unknown 不误分：标题和渠道都看不出时返回 unknown，绝不硬塞', () => {
    expect(classifyKind(lead({ kind: '', channel: '官网', jobTitle: '软件开发工程师' }))).toBe('unknown');
    // 「27届」的「届」命中 campus，但纯「2026 届」没有上下文也算命中 —— 这里守的是
    // 没有任何线索时不猜（现实数据里这类行很少，全进「全部」就好）
    expect(classifyKind(lead({ kind: '', channel: '官网', jobTitle: 'Java 开发' }))).toBe('unknown');
  });

  it('结构化 kind 是乱值时按空处理（归一防线在 parseJobFeed，这里再兜一层）', () => {
    expect(classifyKind(lead({ kind: 'fulltime', channel: '官网', jobTitle: '实习开发' }))).toBe('intern');
  });
});

describe('countByCategory / countByKind', () => {
  it('计数齐全、未出现的方向为 0；kind 的 unknown 有计数（UI 不展示）', () => {
    const leads = [
      lead({ jobTitle: 'Java 后端' }),
      lead({ jobTitle: 'AI Agent 算法工程师' }),
      lead({ jobTitle: '前端开发' }),
      lead({ jobTitle: '行政助理', kind: '', channel: '官网' }),
    ];
    const byCategory = countByCategory(leads);
    expect(byCategory.backend).toBe(1);
    expect(byCategory.ai).toBe(1);
    expect(byCategory.frontend).toBe(1);
    expect(byCategory.other).toBe(1);
    expect(byCategory.data).toBe(0);
    // 键齐全（UI 遍历固定顺序不会 undefined）
    const keys = Object.keys(byCategory) as JobCategory[];
    expect(keys).toHaveLength(9);
    expect(JOB_CATEGORY_LABEL[keys[0]]).toBe('后端');

    const byKind = countByKind(leads);
    expect(byKind.unknown).toBe(4);
    expect(byKind.intern).toBe(0);
    expect(byKind.campus).toBe(0);
  });
});

describe('groupByCompany', () => {
  it('★ 按公司名聚合并排序，组内保持原顺序', () => {
    const groups = groupByCompany([
      lead({ company: '哔哩哔哩', jobTitle: '前端开发' }),
      lead({ company: '星环科技', jobTitle: 'Java 后端' }),
      lead({ company: '哔哩哔哩', jobTitle: '数据分析' }),
      lead({ company: 'Alibaba', jobTitle: '测试开发' }),
    ]);
    // zh 排序规则：汉字按拼音（哔 bō < 星 xīng），拉丁字母排在汉字后面
    expect(groups.map((group) => group.company)).toEqual(['哔哩哔哩', '星环科技', 'Alibaba']);
    expect(groups[0].leads.map((item) => item.jobTitle)).toEqual(['前端开发', '数据分析']);
    expect(groups[2].leads).toHaveLength(1);
  });

  it('空输入返回空数组', () => {
    expect(groupByCompany([])).toEqual([]);
  });
});

describe('countByCity', () => {
  it('★ 多值城市逐个计数，按数量降序（同数按名称序）', () => {
    const counts = countByCity([
      lead({ city: '上海市,北京' }),
      lead({ city: '上海市' }),
      lead({ city: '北京' }),
      lead({ city: '上海市、杭州' }),
      lead({ city: '' }),
    ]);
    expect(counts[0]).toEqual({ city: '上海市', count: 3 });
    expect(counts[1]).toEqual({ city: '北京', count: 2 });
    expect(counts[2].count).toBe(1);
    // 空串不产生假城市
    expect(counts).toHaveLength(3);
  });

  it('空输入返回空数组', () => {
    expect(countByCity([])).toEqual([]);
  });
});
