/**
 * core/match.mjs —— 不用模型也能做的「JD ↔ 画像」匹配。
 *
 * 为什么要有这个：模型打分依赖 API key 和网络，一次几秒；
 * 而「这条 JD 要求 12 项技术，我覆盖了几项、缺哪几项」是个确定性问题，
 * 本地几十毫秒就能算出来，而且**结果可复现**——同样的输入永远同样的输出。
 *
 * 分工：match 给事实（覆盖 8/12，缺 K8s、Kafka、gRPC、消息队列），
 *       score 给判断（值不值得投、为什么）。两者不互相替代。
 */

/**
 * 技术词表。`key` 是展示用的规范名，`alias` 是 JD 里可能出现的写法。
 *
 * 只收「写了就意味着要求会」的词。像「计算机基础」「沟通能力」这种人人都有、
 * 匹配了也不产生信息的词，一律不收 —— 收了只会让覆盖率虚高到 90%，那就没用了。
 */
export const TERMS = [
  { key: 'C++', alias: ['c++', 'cpp', 'c plus plus'] },
  { key: 'C', alias: ['c 语言', 'c语言'] },
  { key: 'Java', alias: ['java'] },
  { key: 'Go', alias: ['golang', 'go 语言', 'go语言'] },
  { key: 'Python', alias: ['python'] },
  { key: 'Rust', alias: ['rust'] },
  { key: 'TypeScript', alias: ['typescript', 'ts'] },
  { key: 'JavaScript', alias: ['javascript', 'js'] },
  { key: 'Linux', alias: ['linux', 'unix'] },
  { key: '多线程', alias: ['多线程', '并发编程', '线程池', 'pthread'] },
  { key: '网络编程', alias: ['网络编程', 'socket', 'tcp/ip', 'tcp', 'udp', 'epoll', 'io 多路复用', 'io多路复用'] },
  { key: '内存管理', alias: ['内存管理', '内存池', 'allocator', 'gc'] },
  { key: '分布式', alias: ['分布式', '微服务', 'soa'] },
  { key: 'RPC', alias: ['rpc', 'grpc', 'thrift', 'dubbo'] },
  { key: '消息队列', alias: ['消息队列', 'kafka', 'rabbitmq', 'rocketmq', 'mq'] },
  { key: '缓存', alias: ['缓存', 'redis', 'memcached'] },
  { key: '数据库', alias: ['数据库', 'mysql', 'postgresql', 'postgres', 'sql', 'oracle'] },
  { key: 'NoSQL', alias: ['nosql', 'mongodb', 'hbase', 'cassandra'] },
  { key: '容器', alias: ['docker', '容器', 'kubernetes', 'k8s', 'containerd'] },
  { key: 'CI/CD', alias: ['ci/cd', '持续集成', 'jenkins', 'gitlab ci', 'github actions'] },
  { key: 'Linux 内核', alias: ['内核', 'kernel', '驱动'] },
  { key: '性能优化', alias: ['性能优化', '性能调优', 'profiling', 'perf', '火焰图'] },
  { key: '可观测性', alias: ['可观测', '监控', 'prometheus', 'grafana', '链路追踪', 'tracing'] },
  { key: '存储', alias: ['存储引擎', '文件系统', '对象存储', 's3'] },
  { key: '算法', alias: ['算法', '数据结构', 'leetcode'] },
  { key: '大模型', alias: ['大模型', 'llm', 'transformer', '微调', 'rag'] },
  { key: 'Agent', alias: ['agent', '智能体', 'tool calling'] },
  { key: '向量检索', alias: ['向量', 'embedding', 'pgvector', 'faiss', 'milvus'] },
  { key: '前端', alias: ['react', 'vue', '前端', 'next.js'] },
  { key: '测试', alias: ['单元测试', 'pytest', 'gtest', '自动化测试'] },
];

/** 要求强度词：出现在同一行，说明这一条是硬要求。 */
const MUST_HINT = /(必须|要求|至少|熟悉|精通|掌握|具备)/;

/**
 * 判断一段文本里是否出现了某个别名。
 *
 * 纯拉丁别名要用边界判定，否则 `go` 会命中 `google`、`c` 会命中 `c++`。
 * 中文别名直接 includes —— 中文没有词边界，加 `\b` 反而会失效。
 */
export function containsTerm(text, alias) {
  const source = String(text ?? '').toLowerCase();
  const needle = String(alias ?? '').toLowerCase();
  if (!needle) return false;

  if (/^[a-z0-9 +#./-]+$/.test(needle) && /[a-z]/.test(needle)) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 只在「单词字符」那一侧加边界：`c++` 的尾巴是符号，
    // 加尾边界会让 `C++17` 匹配不上 `c++`，而这种写法在 JD 里到处都是。
    const head = /^[a-z0-9]/.test(needle) ? '(?<![a-z0-9])' : '';
    const tail = /[a-z0-9]$/.test(needle) ? '(?![a-z0-9])' : '';
    return new RegExp(`${head}${escaped}${tail}`, 'i').test(source);
  }
  return source.includes(needle);
}

/**
 * 从 JD 正文里抽出技术要求。
 *
 * @param {string} jd
 * @returns {{ key: string, must: boolean }[]}
 */
export function extractRequirements(jd) {
  const lines = String(jd ?? '').split(/\r?\n/);
  const found = new Map();

  for (const line of lines) {
    const isMustLine = MUST_HINT.test(line);
    for (const term of TERMS) {
      if (found.get(term.key)?.must) continue;
      const hit = term.alias.some((alias) => containsTerm(line, alias));
      if (hit) found.set(term.key, { key: term.key, must: found.get(term.key)?.must || isMustLine });
    }
  }

  // 整段兜底：如果一行都没命中，说明 JD 可能是一整段没有换行，再扫一次全文
  if (found.size === 0) {
    for (const term of TERMS) {
      if (term.alias.some((alias) => containsTerm(jd, alias))) found.set(term.key, { key: term.key, must: false });
    }
  }

  return [...found.values()];
}

/**
 * 画像 → 技术词集合。技能表 + 每个项目的技术栈都要算进去
 * （很多人只填技能表，但真正的证据在项目栈里）。
 *
 * 占位符（`【技能，一条一项：C++17 / epoll …】`）要先剔掉：
 * 模板里列举的技术词会被当成「你会」，于是刚 init 完就显示「覆盖 2/4」——
 * 这个数字不但没用，还是错的。
 */
export function profileTerms(profile) {
  const bag = new Set();
  const push = (value) => {
    if (!value) return;
    const text = String(value).replace(/【[^】]*】/g, ' ');
    for (const term of TERMS) {
      if (term.alias.some((alias) => containsTerm(text, alias))) bag.add(term.key);
    }
  };

  for (const skill of profile?.skills ?? []) push(skill);
  for (const project of profile?.projects ?? []) {
    for (const item of project?.stack ?? []) push(item);
    push(project?.name);
  }
  return bag;
}

/**
 * 匹配。纯函数，无网络，无模型。
 *
 * @param {string} jd
 * @param {object} profile
 * @returns {{ required: string[], covered: string[], missing: string[], mustMissing: string[], ratio: number }}
 */
export function matchJd(jd, profile) {
  const required = extractRequirements(jd);
  const owned = profileTerms(profile);

  const covered = required.filter((item) => owned.has(item.key)).map((item) => item.key);
  const missing = required.filter((item) => !owned.has(item.key));
  const mustMissing = missing.filter((item) => item.must).map((item) => item.key);

  return {
    required: required.map((item) => item.key),
    covered,
    missing: missing.map((item) => item.key),
    mustMissing,
    ratio: required.length ? covered.length / required.length : 0,
  };
}

/** 给人看的一行结论。 */
export function describeMatch(result) {
  if (!result.required.length) return '这段 JD 里没有识别到明确技术词（可能写得太笼统，或者只给了岗位标题）。';
  const pct = Math.round(result.ratio * 100);
  const tail = result.missing.length ? `；缺 ${result.missing.join('、')}` : '；没有缺口';
  const hard = result.mustMissing.length ? `（其中硬要求缺：${result.mustMissing.join('、')}）` : '';
  return `覆盖 ${result.covered.length}/${result.required.length}（${pct}%）${tail}${hard}`;
}
