/**
 * 岗位（v2.1/v2.2）—— 「招聘信息流」，打开网页就能看到，不用再手动导 CSV。
 *
 * 数据来自 `app/dist/job-feed.js`（feed 抓完自动写），运行时用 `<script>` 加载。
 * **这些岗位不是投递记录**：它们不进 localStorage、不进「本周投递/漏斗」，
 * 只有你点「想投」才生成一条真正的 Application。
 *
 * v2.2 四维分类（判定全在 lib/jobCategories.ts 纯函数层）：
 * ① 岗位方向标签行 ② 校招/实习标签行 ③ 带数量的城市标签行（原下拉升级）
 * ④ 「按公司看」聚合开关（组内展开/收起，按组分页）。
 *
 * 三个必须守住的口径：
 * 1. 情报区永远不显示「本周投递多少」这类把你自己的数字和抓来的岗位混在一起的统计；
 * 2. 已投过的岗位打「已投」标记（按 公司+岗位名 比对），避免重复投；
 * 3. 没跑过 feed 时不是空白页，而是明确告诉你下一步做什么。
 */

import { useEffect, useMemo, useState } from 'react';
import type { AppApi } from '../lib/api';
import { loadJobFeed, leadKey, type JobFeedState, type JobLead } from '../lib/jobFeed';
import {
  classifyJob,
  classifyKind,
  countByCategory,
  countByCity,
  countByKind,
  groupByCompany,
  JOB_CATEGORY_LABEL,
  JOB_CATEGORY_ORDER,
  JOB_KIND_LABEL,
  type JobCategory,
} from '../lib/jobCategories';
import { CLS } from '../lib/classTokens';
import { cx } from '../lib/util';

type FeedState = JobFeedState | { status: 'loading'; generatedAt: null; sources: []; leads: [] };

const PAGE_SIZE = 60;

/** 城市标签行最多显示几个（其余进「更多城市」下拉，别把筛选区挤成三行） */
const CITY_ROW_MAX = 12;

type CategoryFilter = 'all' | JobCategory;
type KindFilter = 'all' | 'intern' | 'campus';

/**
 * 四个筛选维度 + 搜索词的统一过滤。
 * @param skip 某一维度跳过自己（给其它维度的计数用：切「算法·AI」时城市计数不该被它影响）
 */
function filterLeads(
  leads: JobLead[],
  skip: 'category' | 'kind' | 'city' | null,
  query: string,
  city: string,
  category: CategoryFilter,
  kind: KindFilter,
  onlyUnapplied: boolean,
  appliedKeys: Set<string>,
): JobLead[] {
  const q = query.trim().toLowerCase();
  return leads.filter((lead) => {
    if (q && !`${lead.company} ${lead.jobTitle}`.toLowerCase().includes(q)) return false;
    if (skip !== 'category' && category !== 'all' && classifyJob(lead.jobTitle) !== category) return false;
    if (skip !== 'kind' && kind !== 'all' && classifyKind(lead) !== kind) return false;
    // 与 countByCity 同源：按 [，,、/] 拆 token 后**精确相等**。
    // 子串匹配会把「北京市」吞进「北京」标签（实测 652 → 1141），标签数字与结果对不上。
    if (
      skip !== 'city' &&
      city !== '全部' &&
      !lead.city.split(/[，,、/]/).map((part) => part.trim()).includes(city)
    ) {
      return false;
    }
    if (onlyUnapplied && appliedKeys.has(leadKey(lead))) return false;
    return true;
  });
}

/** 一条岗位的方向/通道小标签（known 才显示；unknown 不标注，别给用户假信息） */
function kindLabelOf(lead: JobLead): string {
  const resolved = classifyKind(lead);
  return resolved === 'unknown' ? '' : JOB_KIND_LABEL[resolved];
}

export function JobsView({ api }: { api: AppApi }) {
  const [feed, setFeed] = useState<FeedState>({ status: 'loading', generatedAt: null, sources: [], leads: [] });
  const [query, setQuery] = useState('');
  const [city, setCity] = useState<string>('全部');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [kind, setKind] = useState<KindFilter>('all');
  const [onlyUnapplied, setOnlyUnapplied] = useState(false);
  const [byCompany, setByCompany] = useState(false);
  /** 公司聚合视图里哪些组被展开（默认全收起 —— 一眼先看有哪些公司在招） */
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [limit, setLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    let alive = true;
    void loadJobFeed().then((state) => {
      if (alive) setFeed(state);
    });
    return () => {
      alive = false;
    };
  }, []);

  const appliedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const app of api.db.applications) {
      const company = api.db.companies.find((item) => item.id === app.companyId);
      keys.add(`${(company?.name ?? '').trim().toLowerCase()}|${app.jobTitle.trim().toLowerCase()}`);
    }
    return keys;
  }, [api.db.applications, api.db.companies]);

  const leads = feed.status === 'ready' ? feed.leads : [];

  const filtered = useMemo(
    () => filterLeads(leads, null, query, city, category, kind, onlyUnapplied, appliedKeys),
    [leads, query, city, category, kind, onlyUnapplied, appliedKeys],
  );

  // 各维度的标签计数「跳过自己」：点开「算法·AI」后城市计数不该只剩 AI 的城市，
  // 否则标签行会随点击塌缩，用户切不回去。
  const categoryBase = useMemo(
    () => filterLeads(leads, 'category', query, city, category, kind, onlyUnapplied, appliedKeys),
    [leads, query, city, category, kind, onlyUnapplied, appliedKeys],
  );
  const kindBase = useMemo(
    () => filterLeads(leads, 'kind', query, city, category, kind, onlyUnapplied, appliedKeys),
    [leads, query, city, category, kind, onlyUnapplied, appliedKeys],
  );
  const cityBase = useMemo(
    () => filterLeads(leads, 'city', query, city, category, kind, onlyUnapplied, appliedKeys),
    [leads, query, city, category, kind, onlyUnapplied, appliedKeys],
  );

  const categoryCounts = useMemo(() => countByCategory(categoryBase), [categoryBase]);
  const kindCounts = useMemo(() => countByKind(kindBase), [kindBase]);
  const cityCounts = useMemo(() => countByCity(cityBase), [cityBase]);

  const topCities = cityCounts.slice(0, CITY_ROW_MAX);
  const restCities = cityCounts.slice(CITY_ROW_MAX).map((item) => item.city);

  /** 平铺视图：分页按条 */
  const shown = filtered.slice(0, limit);

  /** 公司聚合视图：分页按组 */
  const companyGroups = useMemo(() => groupByCompany(filtered), [filtered]);
  const shownGroups = companyGroups.slice(0, limit);

  const takeLead = (lead: JobLead): void => {
    const id = api.addApplication({
      companyName: lead.company,
      jobTitle: lead.jobTitle,
      status: 'wishlist',
      city: lead.city,
      jdUrl: lead.url,
      salaryText: lead.salary,
      // Channel 是受限枚举（types.ts：official / boss / shixiseng / ...），没有 '官网' 字面量
      channel: lead.channel === '官网' ? 'official' : undefined,
    });
    if (id) api.toast(`已加入「想投」：${lead.company} · ${lead.jobTitle}`);
  };

  const renderRow = (lead: JobLead) => {
    const applied = appliedKeys.has(leadKey(lead));
    const direction = JOB_CATEGORY_LABEL[classifyJob(lead.jobTitle)];
    const kindLabel = kindLabelOf(lead);
    return (
      <li key={`${lead.company}|${lead.jobTitle}|${lead.url}`} className="jobfeed-row">
        <div className="jobfeed-main">
          <span className="jobfeed-title">
            {lead.jobTitle}
            <span className="jobfeed-chiprow">
              <span className={CLS.aj}>{direction}</span>
              {kindLabel ? <span className={CLS.aj}>{kindLabel}</span> : null}
            </span>
          </span>
          <span className={CLS.d}>
            {lead.company}
            {lead.city ? ` · ${lead.city}` : ''}
            {lead.salary ? ` · ${lead.salary}` : ''}
          </span>
          {/* v2.3：投递地址明文可见（完整文本在 DOM 里，可复制；视觉过长才省略号截断） */}
          {lead.url ? (
            <a
              className={cx(CLS.d, 'jobfeed-url')}
              href={lead.url}
              target="_blank"
              rel="noreferrer"
              title={lead.url}
            >
              {lead.url}
            </a>
          ) : null}
        </div>
        <div className={CLS.r}>
          {applied ? <span className="jobfeed-badge">已投</span> : null}
          {lead.url ? (
            <a className={CLS.k} href={lead.url} target="_blank" rel="noreferrer">
              去官网
            </a>
          ) : null}
          <button
            type="button"
            className={CLS.h}
            onClick={() => takeLead(lead)}
            disabled={applied}
          >
            {applied ? '已在看板' : '想投'}
          </button>
        </div>
      </li>
    );
  };

  return (
    <div className="page">
      <div className={CLS.ao}>
        <h2 className={CLS.am}>岗位</h2>
        {feed.status === 'ready' ? (
          <span className={CLS.d}>
            {feed.leads.length} 条在招 · {feed.sources.length} 个源
            {feed.generatedAt ? ` · 更新于 ${feed.generatedAt.slice(5, 16).replace('T', ' ')}` : ''}
          </span>
        ) : null}
      </div>

      {feed.status === 'loading' ? <p className={CLS.d}>正在读取岗位数据…</p> : null}

      {feed.status === 'missing' ? (
        <div className={CLS.C}>
          <p className={CLS.z}>还没有岗位数据</p>
          <p className={CLS.A}>
            先在电脑上跑一次抓取：在项目目录执行 <code>node feed/cli.mjs</code>，
            它会抓取 7 个招聘源并把结果写成这份数据，刷新本页即可看到。
          </p>
          <p className={CLS.u}>
            抓取在命令行里完成（这是刻意的：网页本身不发任何网络请求，只读本地数据）。
          </p>
        </div>
      ) : null}

      {feed.status === 'ready' ? (
        <>
          <div className={CLS.r}>
            <input
              className={CLS.G}
              placeholder="搜公司或岗位"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setLimit(PAGE_SIZE);
              }}
            />
            <label className={CLS.d}>
              <input
                type="checkbox"
                checked={onlyUnapplied}
                onChange={(event) => {
                  setOnlyUnapplied(event.target.checked);
                  setLimit(PAGE_SIZE);
                }}
              />{' '}
              只看没投过的
            </label>
            <label className={CLS.d}>
              <input
                type="checkbox"
                checked={byCompany}
                data-testid="jobfeed-by-company"
                onChange={(event) => {
                  setByCompany(event.target.checked);
                  setLimit(PAGE_SIZE);
                }}
              />{' '}
              按公司看
            </label>
            <span className={CLS.d}>筛出 {filtered.length} 条</span>
          </div>

          {/* 维度一：岗位方向（判定与标签顺序全在 jobCategories 纯函数层） */}
          <div className="jobfeed-chips">
            <button
              type="button"
              className={cx(CLS.v, category === 'all' && 'is-active')}
              onClick={() => {
                setCategory('all');
                setLimit(PAGE_SIZE);
              }}
            >
              全部 ({categoryBase.length})
            </button>
            {JOB_CATEGORY_ORDER.map((key) => (
              <button
                key={key}
                type="button"
                className={cx(CLS.v, category === key && 'is-active')}
                onClick={() => {
                  setCategory(key);
                  setLimit(PAGE_SIZE);
                }}
              >
                {JOB_CATEGORY_LABEL[key]} ({categoryCounts[key]})
              </button>
            ))}
          </div>

          {/* 维度二：校招 / 实习。unknown 不单列 —— 它们只出现在「全部」里 */}
          <div className="jobfeed-chips">
            <button
              type="button"
              className={cx(CLS.v, kind === 'all' && 'is-active')}
              onClick={() => {
                setKind('all');
                setLimit(PAGE_SIZE);
              }}
            >
              全部 ({kindBase.length})
            </button>
            {(['campus', 'intern'] as const).map((key) => (
              <button
                key={key}
                type="button"
                className={cx(CLS.v, kind === key && 'is-active')}
                onClick={() => {
                  setKind(key);
                  setLimit(PAGE_SIZE);
                }}
              >
                {JOB_KIND_LABEL[key]} ({kindCounts[key]})
              </button>
            ))}
          </div>

          {/* 维度三：城市。原下拉升级成带数量的标签行；超出 12 个的进「更多城市」 */}
          <div className="jobfeed-chips">
            <button
              type="button"
              className={cx(CLS.v, city === '全部' && 'is-active')}
              onClick={() => {
                setCity('全部');
                setLimit(PAGE_SIZE);
              }}
            >
              全部 ({cityBase.length})
            </button>
            {topCities.map((item) => (
              <button
                key={item.city}
                type="button"
                className={cx(CLS.v, city === item.city && 'is-active')}
                onClick={() => {
                  setCity(item.city);
                  setLimit(PAGE_SIZE);
                }}
              >
                {item.city} ({item.count})
              </button>
            ))}
            {restCities.length > 0 ? (
              <select
                className={CLS.q}
                value={restCities.includes(city) ? city : ''}
                onChange={(event) => {
                  if (event.target.value) setCity(event.target.value);
                  setLimit(PAGE_SIZE);
                }}
              >
                <option value="">更多城市…</option>
                {restCities.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>

          {filtered.length === 0 ? (
            <div className={CLS.C}>
              <p className={CLS.A}>当前筛选条件下没有岗位，换个方向/城市/关键词。</p>
            </div>
          ) : byCompany ? (
            /* 维度四：公司聚合。默认收起，点组名展开该公司的岗位行；分页按组 */
            <ul className="jobfeed-groups">
              {shownGroups.map((group) => {
                const isOpen = expanded[group.company] === true;
                const cities = [
                  ...new Set(
                    group.leads.flatMap((lead) =>
                      lead.city.split(/[，,、/]/).map((part) => part.trim()).filter(Boolean),
                    ),
                  ),
                ];
                return (
                  <li key={group.company} className="jobfeed-group">
                    <button
                      type="button"
                      className="jobfeed-group__head"
                      data-testid="jobfeed-group-head"
                      onClick={() => setExpanded((prev) => ({ ...prev, [group.company]: !isOpen }))}
                    >
                      <span>
                        {isOpen ? '▾' : '▸'} {group.company}
                      </span>
                      <span className="jobfeed-group__meta">
                        {group.leads.length} 个岗位
                        {cities.length > 0 ? ` · ${cities.join('、')}` : ''}
                      </span>
                    </button>
                    {isOpen ? <ul className="jobfeed-list">{group.leads.map(renderRow)}</ul> : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <ul className="jobfeed-list">{shown.map(renderRow)}</ul>
          )}

          {(() => {
            const hidden = byCompany ? companyGroups.length - shownGroups.length : filtered.length - shown.length;
            if (hidden <= 0) return null;
            return (
              <div className={CLS.r}>
                <button type="button" className={CLS.b} onClick={() => setLimit(limit + PAGE_SIZE)}>
                  再看 {Math.min(PAGE_SIZE, hidden)} {byCompany ? '组' : '条'}
                </button>
                <span className={CLS.d}>
                  已显示 {byCompany ? shownGroups.length : shown.length} /{' '}
                  {byCompany ? companyGroups.length : filtered.length}
                </span>
              </div>
            );
          })()}
        </>
      ) : null}
    </div>
  );
}
