/**
 * 列表视图。
 *
 * v2.3 起这里是**三个页签**：`职位消息`（默认，岗位情报 JobsView）、
 * `全部投递`（表格，本文下面那个）与 `沉默待办`（模块四）。
 * 用户裁决的分工：列表看职位消息，看板记自己要投的 —— 清掉误导入的假投递后，
 * 列表不该跟着空掉。页签放在页面里而不是导航里（PRD §E.1：不加导航项）。
 * 表格部分：可排序、可筛选，重点突出沉默天数，stale 行整行浅红底。
 */

import { useEffect, useMemo, useState } from 'react';
import type { AppApi } from '../lib/api';
import type { Channel, Status } from '../types';
import {
  ALL_STATUSES,
  CHANNEL_LABEL,
  CHANNEL_OPTIONS,
  STATUS_LABEL,
  buildNoteIndex,
  effectiveStaleDays,
  nextInterviewOf,
  rejectedRoundShort,
  silenceStateOf,
} from '../lib/rules';
import { fmtDate, fmtDateTime, timeValue } from '../lib/date';
import { companyLabel, cx } from '../lib/util';
import { isDeleted } from '../lib/trash';
import { useVirtualList } from '../lib/virtual';
import { DEFAULT_LIST_FILTERS, loadListFilters, saveListFilters, type ListFilterState } from '../lib/storage';
import { CLS } from '../lib/classTokens';
import { silenceRowsOf } from '../lib/silence/list';
import { LegacyBindPanel } from './resume/LegacyBindPanel';
import { SilenceList } from './list/SilenceList';
import { JobsView } from './JobsView';

/**
 * 列表行高（px）。固定值 —— 虚拟滚动靠它算区间，改 CSS 必须同步改这里。
 * 38 = 上下 padding 9×2 + 行内文字 20（12px 字号 × 1.66 行高）
 */
const ROW_HEIGHT = 38;

type SortKey =
  | 'company'
  | 'jobTitle'
  | 'city'
  | 'channel'
  | 'version'
  | 'appliedAt'
  | 'silence'
  | 'nextAction'
  | 'status';

const SORT_LABEL: Record<SortKey, string> = {
  company: '公司',
  jobTitle: '岗位',
  city: '城市',
  channel: '渠道',
  version: '简历版本',
  appliedAt: '投递日',
  silence: '沉默天数',
  nextAction: '下一次动作',
  status: '状态',
};

/** 页签一：全部投递（表格 + 筛选 + 虚拟滚动），v1.0 之前它就是整个列表页 */
function ApplicationsTable({ api }: { api: AppApi }) {
  const { db, now } = api;
  /**
   * 筛选条件跨刷新保留（QA D7）：状态/渠道/简历版本/城市/关键词/排序一起存。
   * 首次渲染读一次缓存，之后每次变化写回；读到的脏值一律回默认值，
   * 免得一条坏缓存把列表筛成空的。
   */
  const [seed] = useState<ListFilterState>(() => loadListFilters() ?? DEFAULT_LIST_FILTERS);
  const [statusFilter, setStatusFilter] = useState<'all' | Status>(() =>
    seed.status === 'all' || (ALL_STATUSES as readonly string[]).includes(seed.status)
      ? (seed.status as 'all' | Status)
      : 'all',
  );
  const [channelFilter, setChannelFilter] = useState<'all' | Channel>(() =>
    seed.channel === 'all' || (CHANNEL_OPTIONS as readonly string[]).includes(seed.channel)
      ? (seed.channel as 'all' | Channel)
      : 'all',
  );
  const [versionFilter, setVersionFilter] = useState<'all' | string>(() => seed.version || 'all');
  /** 城市多选：从现有数据里动态去重，'' 代表「未填城市」 */
  const [cityFilter, setCityFilter] = useState<string[]>(() => seed.cities);
  const [cityOpen, setCityOpen] = useState(false);
  /** 旧数据归类面板（v0.9.1 / R-RES-9 的次入口） */
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [keyword, setKeyword] = useState<string>(() => seed.keyword);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>(() =>
    Object.prototype.hasOwnProperty.call(SORT_LABEL, seed.sortKey)
      ? { key: seed.sortKey as SortKey, dir: seed.sortDir }
      : { key: 'silence', dir: 'desc' },
  );

  useEffect(() => {
    saveListFilters({
      status: statusFilter,
      channel: channelFilter,
      version: versionFilter,
      cities: cityFilter,
      keyword,
      sortKey: sort.key,
      sortDir: sort.dir,
    });
  }, [statusFilter, channelFilter, versionFilter, cityFilter, keyword, sort]);

  /**
   * v0.9 / T06：版本筛选按 **id**（版本改名不漂移），旧文本快照统一归一个桶。
   * 曾经按文本去重筛选 —— 同一份简历被手输成三种写法就裂成三行，查无此简历。
   */
  const versionOptions = useMemo(() => {
    const rows = db.resumeVersions
      .filter((version) => !isDeleted(version))
      .map((version) => ({ key: version.id, label: version.label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'));
    return db.applications.some((app) => !app.resumeVersionId && app.resumeVersion)
      ? [...rows, { key: 'legacy', label: '未绑定（旧数据）' }]
      : rows;
  }, [db.resumeVersions, db.applications]);

  /** 版本 id → 展示名 + 是否还在（悬空显示要加「（已删除）」；先建索引，渲染期不嵌套扫描） */
  const versionIndex = useMemo(() => {
    const map = new Map<string, { label: string; alive: boolean }>();
    for (const version of db.resumeVersions) {
      map.set(version.id, { label: version.label, alive: !isDeleted(version) });
    }
    return map;
  }, [db.resumeVersions]);

  /** 旧缓存里的筛选项可能是文本（v0.9 之前），对不上现在的选项就回落「全部」 */
  const effectiveVersionFilter =
    versionFilter === 'all' || versionOptions.some((option) => option.key === versionFilter)
      ? versionFilter
      : 'all';

  /** 城市选项：不硬编码，全从现有投递里动态去重 */
  const cities = useMemo(() => {
    const counter = new Map<string, number>();
    for (const app of db.applications) {
      const key = (app.city || '').trim();
      counter.set(key, (counter.get(key) || 0) + 1);
    }
    return [...counter.entries()]
      .sort((a, b) => {
        if (a[0] === '') return 1;
        if (b[0] === '') return -1;
        return a[0].localeCompare(b[0], 'zh-Hans-CN');
      })
      .map(([value, count]) => ({ value, label: value || '未填城市', count }));
  }, [db.applications]);

  const toggleCity = (value: string): void => {
    setCityFilter((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value],
    );
  };

  const rows = useMemo(() => {
    const keywordText = keyword.trim().toLowerCase();
    // 索引只建一次：否则每行都要扫一遍全库时间线（O(投递数 × 时间线条数)）
    const noteIndex = buildNoteIndex(db.notes);
    const list = db.applications
      .map((app) => {
        const silence = silenceStateOf(app, db.notes, db.settings, now, noteIndex);
        const next = nextInterviewOf(db.interviews, app.id, now);
        // v0.9 / T06：列与排序都显示「解析后」的版本名 —— 悬空补（已删除），旧数据显示文本
        const bound = app.resumeVersionId ? versionIndex.get(app.resumeVersionId) : undefined;
        const versionCell = bound
          ? bound.alive
            ? bound.label
            : `${bound.label}（已删除）`
          : app.resumeVersion || '';
        return {
          app,
          silence,
          next,
          company: companyLabel(db.companies, app.companyId),
          noteCount: noteIndex.get(app.id)?.length ?? 0,
          versionCell,
        };
      })
      .filter((row) => {
        if (statusFilter !== 'all' && row.app.status !== statusFilter) return false;
        if (channelFilter !== 'all' && (row.app.channel || 'other') !== channelFilter) return false;
        if (effectiveVersionFilter !== 'all') {
          const key = row.app.resumeVersionId ?? (row.app.resumeVersion ? 'legacy' : 'none');
          if (key !== effectiveVersionFilter) return false;
        }
        if (cityFilter.length > 0 && !cityFilter.includes((row.app.city || '').trim())) return false;
        if (keywordText) {
          const haystack = `${row.company} ${row.app.jobTitle} ${row.app.city || ''}`.toLowerCase();
          if (!haystack.includes(keywordText)) return false;
        }
        return true;
      });

    const dir = sort.dir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      switch (sort.key) {
        case 'company':
          return a.company.localeCompare(b.company, 'zh-Hans-CN') * dir;
        case 'jobTitle':
          return a.app.jobTitle.localeCompare(b.app.jobTitle, 'zh-Hans-CN') * dir;
        case 'city':
          return (a.app.city || '').localeCompare(b.app.city || '', 'zh-Hans-CN') * dir;
        case 'channel':
          return (a.app.channel || '').localeCompare(b.app.channel || '') * dir;
        case 'version':
          return (a.versionCell || '').localeCompare(b.versionCell || '', 'zh-Hans-CN') * dir;
        case 'appliedAt':
          return (timeValue(a.app.appliedAt) - timeValue(b.app.appliedAt)) * dir;
        case 'silence':
          return (a.silence.days - b.silence.days) * dir;
        case 'nextAction': {
          const av = timeValue(a.app.nextActionAt || a.next?.scheduledAt || null);
          const bv = timeValue(b.app.nextActionAt || b.next?.scheduledAt || null);
          return (av - bv) * dir;
        }
        case 'status':
          return (ALL_STATUSES.indexOf(a.app.status) - ALL_STATUSES.indexOf(b.app.status)) * dir;
        default:
          return 0;
      }
    });
    return list;
  }, [db, now, statusFilter, channelFilter, effectiveVersionFilter, versionIndex, cityFilter, keyword, sort]);

  /**
   * 窗口化（v0.5 / D6）：行高固定 38px（见 styles.css .table td 的 padding
   * + line-height），所以能用纯算术算渲染区间。行高一旦改，这里必须同步改。
   */
  const virtual = useVirtualList({ rowHeight: ROW_HEIGHT, count: rows.length });

  const toggleSort = (key: SortKey): void => {
    setSort((prev) =>
      prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' },
    );
  };

  const clearFilters = (): void => {
    setStatusFilter('all');
    setChannelFilter('all');
    setVersionFilter('all');
    setCityFilter([]);
    setKeyword('');
  };

  const arrow = (key: SortKey): string => (sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : '');

  if (db.applications.length === 0) {
    return (
      <div className="page">
        <div className={CLS.C}>
          <div className={CLS.y}>📋</div>
          <h2 className={CLS.z}>还没有任何投递记录。</h2>
          <p className={CLS.A}>列表会把所有公司摊平给你看，但得先有一家。</p>
          <button type="button" className={CLS.W} onClick={() => api.openNew()}>
            ＋ 记第一家
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className={CLS.ao}>
        <h2 className={CLS.am}>列表</h2>
        <span className={CLS.ad}>
          共 {db.applications.length} 条，当前筛选出 {rows.length} 条
        </span>
        {/*
          旧数据归类的**次入口**（v0.9.1 / R-RES-9）：只有用户主动筛到
          「未绑定（旧数据）」时才出现 —— 这是一个「你正在看一堆没归属的记录」的
          时刻才该给的出口，平时不占视野。挂的是与简历页横幅同一个面板。
        */}
        {effectiveVersionFilter === 'legacy' ? (
          <button type="button" className={CLS.b} onClick={() => setLegacyOpen(true)}>
            逐条归类
          </button>
        ) : null}
      </div>

      {legacyOpen ? <LegacyBindPanel api={api} onClose={() => setLegacyOpen(false)} /> : null}

      <div className="filters">
        <div className="filters__group">
          <select
            className={CLS.q}
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as 'all' | Status)}
          >
            <option value="all">全部状态</option>
            {ALL_STATUSES.map((status) => (
              <option key={status} value={status}>
                {STATUS_LABEL[status]}
              </option>
            ))}
          </select>
          <select
            className={CLS.q}
            value={channelFilter}
            onChange={(event) => setChannelFilter(event.target.value as 'all' | Channel)}
          >
            <option value="all">全部渠道</option>
            {CHANNEL_OPTIONS.map((channel) => (
              <option key={channel} value={channel}>
                {CHANNEL_LABEL[channel]}
              </option>
            ))}
          </select>
          <select
            className={CLS.q}
            value={effectiveVersionFilter}
            onChange={(event) => setVersionFilter(event.target.value)}
          >
            <option value="all">全部简历版本</option>
            {versionOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>

          <div className="multiselect">
            <button
              type="button"
              className={cx(CLS.q, 'multiselect__trigger', cityFilter.length > 0 && 'is-active')}
              onClick={() => setCityOpen(!cityOpen)}
              title="按城市筛选（可多选）"
            >
              {cityFilter.length === 0
                ? '全部城市'
                : cityFilter.length === 1
                  ? cityFilter[0] || '未填城市'
                  : `已选 ${cityFilter.length} 个城市`}
              <span className="multiselect__caret">▾</span>
            </button>
            {cityOpen ? (
              <>
                <div className="ms-backdrop" onClick={() => setCityOpen(false)} />
                <div className="multiselect__panel">
                  {cities.length === 0 ? (
                    <p className={CLS.d}>还没有填过城市</p>
                  ) : (
                    cities.map((city) => (
                      <label key={city.value || '__empty'} className="ms-option">
                        <input
                          type="checkbox"
                          checked={cityFilter.includes(city.value)}
                          onChange={() => toggleCity(city.value)}
                        />
                        <span className="ms-option__label">{city.label}</span>
                        <span className="ms-option__count">{city.count}</span>
                      </label>
                    ))
                  )}
                  <div className="multiselect__foot">
                    <button type="button" className={CLS.k} onClick={() => setCityFilter([])}>
                      清除城市
                    </button>
                    <button type="button" className={CLS.k} onClick={() => setCityOpen(false)}>
                      收起
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </div>

          <input
            className={CLS.G}
            placeholder="搜公司 / 岗位 / 城市"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
        <button type="button" className={CLS.b} onClick={clearFilters}>
          清除筛选
        </button>
      </div>

      {rows.length === 0 ? (
        <div className="quiet quiet--boxed">
          <p className={CLS.Z}>这个筛选下没有公司。</p>
          <p className={CLS.an}>换个条件，或者把筛选清掉。</p>
          <button type="button" className={CLS.b} onClick={clearFilters}>
            清除筛选
          </button>
        </div>
      ) : (
        <div className="table-wrap" ref={virtual.containerRef} onScroll={virtual.onScroll}>
          <table className="table">
            <thead>
              <tr>
                {(Object.keys(SORT_LABEL) as SortKey[]).map((key) => (
                  <th key={key} onClick={() => toggleSort(key)} title="点击排序">
                    {SORT_LABEL[key]}
                    {arrow(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {/* v0.5 / D6：超过阈值时只渲染视口内的行，用两个占位行撑出滚动高度。
                  占位用 <tr> 而不是 div —— <table> 里塞别的元素会被浏览器挪出表格外。 */}
              {virtual.range.padTop > 0 ? (
                <tr aria-hidden="true" className="table__spacer">
                  <td colSpan={9} style={{ height: virtual.range.padTop, padding: 0, border: 0 }} />
                </tr>
              ) : null}
              {rows.slice(virtual.range.start, virtual.range.end).map((row) => {
                const stale = row.silence.level === 'stale';
                const staleAt = effectiveStaleDays(row.app, db.settings);
                return (
                  <tr
                    key={row.app.id}
                    className={cx(stale && 'is-stale')}
                    onClick={() => api.openDetail(row.app.id)}
                  >
                    <td>
                      <span className="table__company">{row.company}</span>
                    </td>
                    <td>{row.app.jobTitle}</td>
                    <td>{row.app.city || '—'}</td>
                    <td>{row.app.channel ? CHANNEL_LABEL[row.app.channel] : '—'}</td>
                    <td className="table__version">{row.versionCell || '—'}</td>
                    <td>{fmtDate(row.app.appliedAt)}</td>
                    <td>
                      {row.silence.level ? (
                        <span className={cx('cell-silence', `cell-silence--${row.silence.level}`)}>
                          {row.silence.days} 天
                          <span className="cell-silence__hint">/ {staleAt} 天</span>
                        </span>
                      ) : (
                        <span className={CLS.d}>—</span>
                      )}
                    </td>
                    <td>
                      {row.app.nextActionAt ? (
                        fmtDate(row.app.nextActionAt)
                      ) : row.next ? (
                        <span className={CLS.d}>{fmtDateTime(row.next.scheduledAt)} 面试</span>
                      ) : (
                        <span className={CLS.d}>—</span>
                      )}
                    </td>
                    <td>
                      <span className="table__status">{STATUS_LABEL[row.app.status]}</span>
                      {row.app.status === 'rejected' ? (
                        row.app.rejectedAtRound === null || row.app.rejectedAtRound === undefined ? (
                          <button
                            type="button"
                            className="link-btn table__round"
                            title="去详情里补录挂在哪一轮"
                            onClick={(event) => {
                              event.stopPropagation();
                              api.openDetail(row.app.id);
                            }}
                          >
                            轮次未记
                          </button>
                        ) : (
                          <span className="table__round-done">{rejectedRoundShort(row.app.rejectedAtRound)}</span>
                        )
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {virtual.range.padBottom > 0 ? (
                <tr aria-hidden="true" className="table__spacer">
                  <td colSpan={9} style={{ height: virtual.range.padBottom, padding: 0, border: 0 }} />
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * 列表页外壳：三个页签 + 页签对应的内容。
 *
 * `api.listTab` 读不到（老测试桩 / 旧 UI 缓存）时按「职位消息」处理 —— 这是新的默认值。
 * JobsView 与 ApplicationsTable 各自带 `.page` 外壳，这里**不再额外包一层**，
 * 避免双重 page 边距；两个页签内容互斥，切走即卸载，切回来重新加载本地 job-feed.js。
 */
export function ListView({ api }: { api: AppApi }) {
  const tab = api.listTab === 'silence' || api.listTab === 'all' ? api.listTab : 'jobs';
  /** 徽标数字与清单同源（silenceRowsOf），两处算法一致才不会「说 7 条只显示 6 条」 */
  const silenceCount = useMemo(() => silenceRowsOf(api.db, api.now).length, [api.db, api.now]);

  return (
    <div className="list-shell">
      <div className="list-tabs" role="tablist" aria-label="列表视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'jobs'}
          className={cx('list-tab', tab === 'jobs' && 'is-active')}
          data-testid="list-tab-jobs"
          onClick={() => api.setListTab('jobs')}
        >
          职位消息
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'all'}
          className={cx('list-tab', tab === 'all' && 'is-active')}
          data-testid="list-tab-all"
          onClick={() => api.setListTab('all')}
        >
          全部投递
          <span className="list-tab__count">{api.db.applications.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'silence'}
          className={cx('list-tab', tab === 'silence' && 'is-active')}
          data-testid="list-tab-silence"
          onClick={() => api.setListTab('silence')}
        >
          沉默待办
          {silenceCount > 0 ? <span className="list-tab__badge">{silenceCount}</span> : null}
        </button>
      </div>

      {tab === 'jobs' ? (
        // 岗位情报自己就是一整页（含 .page 外壳与四维分类），不套额外容器
        <JobsView api={api} />
      ) : tab === 'silence' ? (
        <div className="page">
          <SilenceList api={api} />
        </div>
      ) : (
        <ApplicationsTable api={api} />
      )}
    </div>
  );
}
