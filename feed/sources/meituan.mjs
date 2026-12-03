/**
 * feed/sources/meituan.mjs —— 美团招聘官网（公开 JSON 接口）。
 *
 * 为什么这个源是**骨架的对照组**（规格 §1.1）：纯 JSON、无 HTML 解析、无字体、无限流悬崖。
 * 骨头（net 的并发/间隔/白名单、state 的 seen 幂等、emit 的追加写、cli 的退出码）
 * 全部错在它身上会立刻暴露；错在实习僧身上，一个「少两行」有两种可疑原因，排错成本翻三倍。
 *
 * ## 三条踩过的坑，写在这里免得下次重踩
 *
 * 1. **body 必须是复数 `keywords` + 嵌套 `page` 对象**。单数 `keyword` 与顶层
 *    `pageNo/pageSize` 会被服务端**静默忽略**，返回全站最新 20 条（含产品经理、社招）。
 *    实测对照：`keywords:"zzzqqqxxx"` → 0 条（证明搜索生效）、`keywords:"后端"` → 60 条。
 * 2. **`jobType` 不能塞进请求体**。`{..., jobType:["2"]}` 返回 200 但 `data.list = []`。
 *    实习过滤只能在本地做（`filters.jobTypeAllow`）。
 * 3. **响应没有 `totalCount` 之外的稳定分页信号可用**（`data.page.totalCount` 存在但
 *    排序不是纯 `refreshTime` 倒序 ⇒「第 1 页 = 最新 20 条」不成立），所以档 1 只取第 1 页，
 *    不写依赖 `totalCount` 的分页循环。
 */

import { requestJson } from '../net.mjs';
import { MIN_COMPLETENESS } from '../normalize.mjs';

/** 源 id：注册表键 + `seen.json` 的 key 前缀。小写，**永不变**（变了等于换源）。 */
export const id = 'meituan';

/** 人看的名字（STATUS.md / health.json）。 */
export const label = '美团招聘官网';

/**
 * `来源` 列的值，必须是 `app/src/lib/csvImport.ts` 认识的 `Channel`。
 * 这个源的岗位发布在公司官网上 ⇒ `官网`；超出枚举会落 `other` 并给每行一条 rowIssue。
 */
export const channel = '官网';

/**
 * 最小抓取间隔（小时）。PRD §3.3：公开 JSON、无登录、无 WAF，≤ 2 h 有依据；
 * 实习僧给的 6 h 是因为观测到「约 6 次/URL 后 403」，两者不是同一类东西。
 */
export const intervalHours = 2;

/** 该源没有 GET 端点（唯一入口是下面那个 POST 查询接口）。 */
export const endpoints = [];

/**
 * 非 GET 端点必须在这里逐条声明 `readOnly: true` + 理由（≥10 字）。
 * `net.mjs#allowFetch` 与 `check-feed-boundary` 的 R6 双重校验：
 * 判据是「有没有服务端副作用」，不是「用了什么方法」—— 为了守一条自己编的「只许 GET」，
 * 把唯一干净的源排除掉，是拿规则冒充原则。
 */
export const readOnlyEndpoints = [
  {
    method: 'POST',
    url: 'https://zhaopin.meituan.com/api/official/job/getJobList',
    readOnly: true,
    reason: '分页搜索接口；服务端无写入——同一 body 连发两次返回同一批数据（实测 totalCount 与首条 jobUnionId 相同）',
  },
];

/**
 * 搜索词（**数组**：每条 = 1 个请求）。默认取「不烦」那一支（规格 §4.3 末的二选一）：
 * `['后端实习','后端']` 每轮 ~3-5 条高相关行，代价是要靠 `FILTER_SUSPECT` 护栏看着。
 * 想「不漏」就改成 `[{ q: '实习', expectIntern: true }]` 并去掉 `titleAllow`，接受每轮 ~18 条无关行。
 *
 * `expectIntern` 是**声明的期望**，不是给人看的注释：
 * - `true`  ⇒ 这批"理应全是实习"（实测 `后端实习` 20/20 都是 `jobType=2`）。出现 `jobType≠2`
 *              就说明接口语义或搜索行为变了 ⇒ 打 `JOBTYPE_DRIFT`（真信号）。
 * - `false` ⇒ 这批**设计上就混社招**（实测 `后端` 17/20 是社招）。静默过滤，不报警 ——
 *              把它当 drift 报警，等于每轮都喊「狼来了」，喊到第三次就没人看了。
 */
export const keywords = [
  { q: '后端实习', expectIntern: true },
  { q: '后端', expectIntern: false },
];

/**
 * 过滤声明。执行顺序由 `normalize.applyFilters` 定死：`jobTypeAllow` → `titleDeny` → `titleAllow`。
 *
 * - `jobTypeAllow: [2]` —— 实测枚举 `2` = 实习、`1`/`3` = 社招。**这不是可选项**：
 *   搜 `"后端"` 的实测样本 10 条里只有 1 条是实习，剩下 9 条中 4 条是不含 deny 词的中级社招岗，
 *   从标题上看不出来（例：`AI后端开发工程师` 无 deny 词，但 `jobType=3`）。
 * - `titleDeny` —— 兜住 ① 漏掉的那一天（`无人车资深后端研发工程师` 这类高级社招岗）。
 * - `titleAllow` —— 白名单（取「不烦」）。只做包含判断，**不改写岗位名**。
 */
export const filters = {
  jobTypeAllow: [2],
  titleDeny: /(资深|高级|专家|总监|架构师|负责人|经理|主管|VP)/,
  titleAllow:
    /(后端|服务端|Java|Go|Python|全栈|Agent|大模型|数据开发|数据科学|数仓|大数据|基础架构|中间件|运维研发|研发工程师)/,
};

/**
 * 批量护栏参数。
 * `minRows: 10` —— 实测 `keywords=后端` 返回 20 条/页，给 50% 余量（校招季 / 岗位下线会变少）。
 * `minCompleteness` 一律 `MIN_COMPLETENESS`（0.8），不许就地写 0.8。
 */
export const expect = { minRows: 10, minCompleteness: MIN_COMPLETENESS };

/**
 * `STATUS.md` 备注列的一句话。放这里而不是写死在 cli 里：它描述的是**这个源**的事实
 * （链接是真的详情页，已验证过），换源时不该留在 cli 里。
 */
export const statusNote = '链接：详情页真链接（已验证渲染出岗位名）';

/** 每页条数。站点自己发的是 10 或 20，20 是实测能拿到的最多一页。 */
const PAGE_SIZE = 20;

/** 详情页 URL 模板（实测：真浏览器渲染出了对应岗位名，见规格 §0.1）。 */
const DETAIL_URL = 'https://zhaopin.meituan.com/web/position/detail?jobUnionId=';

/**
 * 该源**没有**公司字段 —— 岗位发布在美团官网上这件事本身就是事实，不是猜测。
 * 副作用：CSV 里所有美团行会归到同一个「公司」下（本来也是同一家），README 已说明。
 */
const COMPANY = '美团';

/**
 * 详情页真链接。**不是降级**：`jobUnionId` 有效 ⇒ 渲染出对应岗位名；
 * 无效 ⇒ 空详情页（这条也是档 2 链接探活可用的信号，档 1 不做）。
 * @param {string|number} jobUnionId
 * @returns {string}
 */
export function detailUrl(jobUnionId) {
  return `${DETAIL_URL}${encodeURIComponent(String(jobUnionId ?? ''))}`;
}

/**
 * 把接口的一行转成原始行（统一形状见 `normalize.toRecord`）。
 *
 * 字段映射（附录 B）：`name` → 岗位（原样不改写）、`cityList[0].name` → 城市（多城市取第一个）、
 * 薪资**没有这个字段**（留空）、`refreshTime`(epoch ms) → ISO、`jobType` 只用于本地过滤。
 *
 * @param {object} item
 * @returns {object}
 */
function toRow(item) {
  const rawCityList = Array.isArray(item?.cityList) ? item.cityList : [];
  const firstCity = rawCityList.length > 0 ? rawCityList[0] : null;
  const refreshTime = Number(item?.refreshTime);
  return {
    jobId: item?.jobUnionId === null || item?.jobUnionId === undefined ? '' : String(item.jobUnionId),
    company: COMPANY,
    jobTitle: typeof item?.name === 'string' ? item.name : '',
    city: firstCity && typeof firstCity.name === 'string' ? firstCity.name : '',
    // 该接口没有薪资字段 —— 恒为空是预期，不是解析坏了（normalize 的 missingSalary 因此恒等于 cards）
    salary: '',
    url: detailUrl(item?.jobUnionId),
    jobType: Number.isFinite(Number(item?.jobType)) ? Number(item.jobType) : null,
    // filters.jobTypeAllow=[2] 保证留下来的全是实习 ⇒ 这里不需要再逐条判 jobType
    kind: 'intern',
    postedAt: Number.isFinite(refreshTime) && refreshTime > 0 ? new Date(refreshTime).toISOString() : null,
  };
}

/**
 * 解析列表响应 → `{ cards, rows, glyphMisses, sourceId }`（`guardBatch` 的入参形状）。
 *
 * 纯函数：不吃网络、不读时钟，所以测试可以只喂 `__fixtures__/meituan-list.json`。
 * 结构不对就**抛**（由 cli 收敛成 `BAD_BODY`）—— 返回空数组会被 `minRows` 误判成
 * 「源站改版」，而实际上是我们读错了字段名，两者的处置完全不同。
 *
 * @param {any} json
 * @returns {{ cards: number, rows: Array<object>, glyphMisses: number, sourceId: string }}
 */
export function parseList(json) {
  const list = json?.data?.list;
  if (!Array.isArray(list)) {
    throw new Error(`美团响应缺少 data.list（拿到的是 ${json === null ? 'null' : typeof json}）`);
  }
  const rows = list.map(toRow).filter((row) => row.jobId !== '');
  return { cards: rows.length, rows, glyphMisses: 0, sourceId: id };
}

/**
 * `jobType` 漂移判定（纯函数，`cli.test.mjs` 直接喂数组，不发请求）。
 *
 * 只有「声明了 `expectIntern: true` 的批次」才需要断言 —— 那种批次理应 20/20 都是 `jobType=2`，
 * 出现别的值说明接口语义变了。`expectIntern: false` 的批次本来就混社招，报 drift 是噪声。
 *
 * @param {Array<object>} list 接口返回的原始列表
 * @param {boolean} expectIntern 该关键词是否"理应全是实习"
 * @returns {{ drift: boolean, total: number, social: number }}
 */
export function judgeJobTypeDrift(list, expectIntern) {
  const rows = Array.isArray(list) ? list : [];
  const social = rows.filter((item) => Number(item?.jobType) !== 2).length;
  return { drift: expectIntern === true && social > 0, total: rows.length, social };
}

/**
 * 抓一轮（每个关键词 1 个请求，按 `jobUnionId` 去重后合并）。
 *
 * @param {{ verbose?: boolean }} [ctx]
 * @returns {Promise<{ cards: number, rows: Array<object>, glyphMisses: number, sourceId: string }>}
 */
export async function fetchJobs(ctx = {}) {
  const verbose = ctx.verbose === true;
  const endpoint = readOnlyEndpoints[0];
  const merged = new Map();

  for (const keyword of keywords) {
    const query = keyword.q;
    const result = await requestJson(endpoint.url, {
      method: endpoint.method,
      sourceId: id,
      // 只允许这 5 个头（白名单见 net.mjs）：不带 Cookie、不带 Authorization、不带你任何身份
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Referer: 'https://zhaopin.meituan.com/web/position',
        Origin: 'https://zhaopin.meituan.com',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
      // ⚠ 复数 keywords + 嵌套 page；不塞 jobType（塞了就返回空 list）
      body: { page: { pageNo: 1, pageSize: PAGE_SIZE }, keywords: query },
    });

    const list = result.json?.data?.list;
    if (!Array.isArray(list)) {
      throw new Error(
        `美团响应缺少 data.list（keywords=${query}, status=${result.status}）：${JSON.stringify(result.json).slice(0, 200)}`,
      );
    }

    // 监控作用（只对「理应全是实习」的批次）：那是真的接口语义变化，值得人看一眼。
    const jobTypes = judgeJobTypeDrift(list, keyword.expectIntern);
    if (jobTypes.drift) {
      console.warn(
        `[meituan] JOBTYPE_DRIFT keywords=${query} 期望全是实习，实到 jobType≠2 有 ${jobTypes.social}/${jobTypes.total} 条（接口语义或搜索行为可能变了，仍按 jobTypeAllow 滤掉）`,
      );
    } else if (verbose && jobTypes.social > 0) {
      // 设计上就混社招的批次：只在 --verbose 时给个统计，不进 stderr、不进 STATUS
      console.log(`[meituan] social=${jobTypes.social}/${jobTypes.total} keywords=${query}（预期内，静默过滤）`);
    }

    for (const item of list) {
      const key = item?.jobUnionId === null || item?.jobUnionId === undefined ? '' : String(item.jobUnionId);
      if (!key || merged.has(key)) continue;
      merged.set(key, item);
    }

    if (verbose) {
      console.log(
        `[meituan] ${endpoint.method} ${endpoint.url} keywords=${query} → ${result.status} list=${list.length} ${result.elapsedMs}ms`,
      );
    }
  }

  const rows = [...merged.values()].map(toRow).filter((row) => row.jobId !== '');
  return { cards: rows.length, rows, glyphMisses: 0, sourceId: id };
}
