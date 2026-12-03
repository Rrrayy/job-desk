/**
 * 岗位（v2.1）—— 「招聘信息流」，打开网页就能看到，不用再手动导 CSV。
 *
 * 数据来自 `app/dist/job-feed.js`（feed 抓完自动写），运行时用 `<script>` 加载。
 * **这些岗位不是投递记录**：它们不进 localStorage、不进「本周投递/漏斗」，
 * 只有你点「想投」才生成一条真正的 Application。
 *
 * 三个必须守住的口径：
 * 1. 情报区永远不显示「本周投递多少」这类把你自己的数字和抓来的岗位混在一起的统计；
 * 2. 已投过的岗位打「已投」标记（按 公司+岗位名 比对），避免重复投；
 * 3. 没跑过 feed 时不是空白页，而是明确告诉你下一步做什么。
 */

import { useEffect, useMemo, useState } from 'react';
import type { AppApi } from '../lib/api';
import { loadJobFeed, leadKey, type JobFeedState, type JobLead } from '../lib/jobFeed';
import { CLS } from '../lib/classTokens';

type FeedState = JobFeedState | { status: 'loading'; generatedAt: null; sources: []; leads: [] };

const PAGE_SIZE = 60;

export function JobsView({ api }: { api: AppApi }) {
  const [feed, setFeed] = useState<FeedState>({ status: 'loading', generatedAt: null, sources: [], leads: [] });
  const [query, setQuery] = useState('');
  const [city, setCity] = useState<string>('全部');
  const [onlyUnapplied, setOnlyUnapplied] = useState(false);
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

  const cities = useMemo(() => {
    const set = new Set<string>();
    for (const lead of leads) {
      for (const part of lead.city.split(/[，,、/]/)) {
        const name = part.trim();
        if (name) set.add(name);
      }
    }
    return ['全部', ...[...set].sort((a, b) => a.localeCompare(b, 'zh'))];
  }, [leads]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return leads.filter((lead) => {
      if (q && !`${lead.company} ${lead.jobTitle}`.toLowerCase().includes(q)) return false;
      if (city !== '全部' && !lead.city.includes(city)) return false;
      if (onlyUnapplied && appliedKeys.has(leadKey(lead))) return false;
      return true;
    });
  }, [leads, query, city, onlyUnapplied, appliedKeys]);

  const shown = filtered.slice(0, limit);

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
            <select
              className={CLS.q}
              value={city}
              onChange={(event) => {
                setCity(event.target.value);
                setLimit(PAGE_SIZE);
              }}
            >
              {cities.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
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
            <span className={CLS.d}>筛出 {filtered.length} 条</span>
          </div>

          {filtered.length === 0 ? (
            <div className={CLS.C}>
              <p className={CLS.A}>当前筛选条件下没有岗位，换个关键词或点「全部」城市。</p>
            </div>
          ) : (
            <ul className="jobfeed-list">
              {shown.map((lead) => {
                const applied = appliedKeys.has(leadKey(lead));
                return (
                  <li key={`${lead.company}|${lead.jobTitle}|${lead.url}`} className="jobfeed-row">
                    <div className="jobfeed-main">
                      <span className="jobfeed-title">{lead.jobTitle}</span>
                      <span className={CLS.d}>
                        {lead.company}
                        {lead.city ? ` · ${lead.city}` : ''}
                        {lead.salary ? ` · ${lead.salary}` : ''}
                      </span>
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
              })}
            </ul>
          )}

          {filtered.length > shown.length ? (
            <div className={CLS.r}>
              <button type="button" className={CLS.b} onClick={() => setLimit(limit + PAGE_SIZE)}>
                再看 {Math.min(PAGE_SIZE, filtered.length - shown.length)} 条
              </button>
              <span className={CLS.d}>
                已显示 {shown.length} / {filtered.length}
              </span>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
