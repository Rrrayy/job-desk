/**
 * test/dom-shim.mjs —— 够用的假 DOM，用来在 node 里跑 web/app.js。
 *
 * 为什么要有它：这个项目的网页是手写 DOM（零依赖），所以任何真实浏览器之外的手段
 * 都测不到它。代价是 bug 全藏在渲染层——日历那次就是：core/todo.mjs 10 条测试全绿，
 * 而页面上点一下什么都没发生。
 *
 * 这个 shim 不追求完备，只求「跑得起来 + 结构可断言」：
 * 元素有 children / className / textContent / 事件 / classList，足够查结构。
 */

/** 最近一次 focus 的元素（测试要断言「套用模板后光标落在标题上」）。 */
export const focusLog = [];

class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
    this.dataset = {};
    this._text = '';
    this.className = '';
    this.id = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.open = false;
    // 表单元素集合：`form.elements.date` 这类访问要能work
    this.elements = new Proxy(
      {},
      {
        get: (target, key) => {
          if (typeof key === 'symbol') return undefined;
          const found = this.children.find((child) => child.attributes?.get?.('name') === key);
          return found ?? (target[key] ??= new El('input'));
        },
        has: () => true,
      },
    );
    this.classList = {
      add: (...names) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const name of names) set.add(name);
        this.className = [...set].join(' ');
      },
      remove: (...names) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const name of names) set.delete(name);
        this.className = [...set].join(' ');
      },
      toggle: (name, force) => {
        const has = this.className.split(/\s+/).includes(name);
        const next = force === undefined ? !has : Boolean(force);
        if (next) this.classList.add(name);
        else this.classList.remove(name);
        return next;
      },
      contains: (name) => this.className.split(/\s+/).includes(name),
    };
  }

  get textContent() {
    if (this.children.length) return this.children.map((child) => child.textContent ?? '').join('');
    return this._text;
  }

  set textContent(value) {
    this.children = [];
    this._text = String(value ?? '');
  }

  /**
   * 极简 innerHTML：只记住字符串，不解析成节点。
   *
   * 缩略图注水就是往 shadow root 里写 `html`，测试只需要断言「内容被换掉了」，
   * 不需要真的建出几千个节点。
   */
  get innerHTML() {
    return this._innerHTML ?? '';
  }

  set innerHTML(value) {
    this._innerHTML = String(value ?? '');
    this.children = [];
    this._text = '';
  }

  /**
   * 极简 attachShadow：返回一个能接收 innerHTML 的节点。
   *
   * 真实浏览器里 shadow root 是隔离 CSS 的关键（缩略图内的 `body{}` / `@page{}`
   * 不能污染主页面）；这里只要形状对得上，够 app.js 走同一条分支即可。
   */
  attachShadow() {
    if (!this.shadowRoot) {
      this.shadowRoot = new El('#shadow-root');
      this.shadowRoot.parentNode = this;
    }
    return this.shadowRoot;
  }

/**
   * 追加子节点。
   *
   * ⚠️ 这里**刻意不展平数组**：真实浏览器的 `Element.append()` 也不展平 ——
   * 传进去一个数组，它会被 `String()` 转成 "[object HTMLSpanElement],..." 印在页面上。
   *
   * 第一版 shim 用 nodes.flat(3) 图省事，恰好把这类 bug 全挡住了：
   * 测试绿，页面上是一串 [object ...]。所以这里必须跟浏览器一样严格。
   */
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      if (typeof node === 'string') {
        const text = new El('#text');
        text._text = node;
        text.parentNode = this;
        this.children.push(text);
        continue;
      }
      if (Array.isArray(node)) {
        // 浏览器的真实行为：数组 → 字符串
        const text = new El('#text');
        text._text = String(node);
        text.parentNode = this;
        this.children.push(text);
        continue;
      }
      node.parentNode = this;
      this.children.push(node);
    }
  }

  appendChild(node) {
    this.append(node);
    return node;
  }

  replaceChildren(...nodes) {
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }

  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'class') this.className = String(value);
    if (name === 'id') this.id = String(value);
    // 布尔属性要与浏览器同义：真机上 `disabled="true"` 就是「点不了」，
    // shim 里只记录 attribute 而不改属性，会让「按钮被禁用」这类断言测了个寂寞。
    if (name === 'disabled') this.disabled = String(value) !== 'false';
    if (name === 'checked') this.checked = String(value) !== 'false';
    if (name.startsWith('data-')) this.dataset[name.slice(5)] = String(value);
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  /** 触发器：测试里点按钮用。 */
  click() {
    for (const handler of this.listeners.get('click') ?? []) handler({ target: this, preventDefault() {} });
  }

  /**
   * 派发任意事件（input / change / keydown…）。
   *
   * 为什么需要：`el()` 把 `oninput` 绑成 addEventListener，不是挂属性，
   * 所以测试里 `textarea.oninput?.(...)` 什么都不会发生 —— 一开始就是这么写错的。
   */
  fire(type, extra = {}) {
    for (const handler of this.listeners.get(type) ?? []) {
      handler({ target: this, preventDefault() {}, stopPropagation() {}, ...extra });
    }
  }

  /** 在有事件代理的容器上派发一次点击（target 是具体元素）。 */
  dispatchClick(target) {
    for (const handler of this.listeners.get('click') ?? []) handler({ target, preventDefault() {} });
  }

  /** 极简选择器匹配：支持 `.cls`、`[data-k]`、`[data-k="v"]`、`tag`，够 shim 用。 */
  matches(selector) {
    const text = String(selector).trim();
    if (text.startsWith('.')) return this.className.split(/\s+/).includes(text.slice(1));
    if (text.startsWith('#')) return this.id === text.slice(1);
    const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(text);
    if (attr) {
      const [, key, value] = attr;
      const actual = key.startsWith('data-') ? this.dataset[key.slice(5)] : this.attributes.get(key);
      if (actual === undefined) return false;
      return value === undefined ? true : String(actual) === value;
    }
    return this.tagName === text.toUpperCase();
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector) {
    return this.findAll((node) => node.matches(selector));
  }

  /** 往上找最近的匹配元素 —— app.js 里 tabs 的点击代理依赖它。 */
  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches?.(selector)) return node;
      node = node.parentNode;
    }
    // 目标本身若就是 nav 项，也能被找到（测试里直接派发到按钮上）
    return null;
  }

  focus() {
    focusLog.push(this);
  }

  reportValidity() {
    return true;
  }

  reset() {
    for (const child of this.children) if (child.attributes.get('name')) child.value = '';
  }

  showModal() {
    this.open = true;
  }

  close() {
    this.open = false;
  }

  /** 深度优先找所有符合条件的元素（测试用）。 */
  findAll(predicate, out = []) {
    for (const child of this.children) {
      if (child.tagName === '#TEXT') continue;
      if (predicate(child)) out.push(child);
      child.findAll(predicate, out);
    }
    return out;
  }

  byClass(name) {
    return this.findAll((node) => node.className.split(/\s+/).includes(name));
  }
}

/** 装一个假 document，返回 { document, window } 以及拿元素的入口。 */
/**
 * 最小 IntersectionObserver：`observe()` 时**同步**回调「可见」。
 *
 * 缩略图注水依赖它做分批，但正确性不许依赖它 —— 所以这里同步回调，
 * 让测试里的「分批」和「全量」走的是同一套断言。
 */
class IntersectionObserverStub {
  constructor(callback) {
    this.callback = callback;
    this.targets = new Set();
  }

  observe(target) {
    this.targets.add(target);
    this.callback([{ target, isIntersecting: true }], this);
  }

  unobserve(target) {
    this.targets.delete(target);
  }

  disconnect() {
    this.targets.clear();
  }
}

/** 在假 DOM 里按 id 找节点（深度优先）。浏览器里就是这行为，不能只会凭空造节点。 */
function findById(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = findById(child, id);
    if (hit) return hit;
  }
  return null;
}

export function installDom() {
  const ids = new Map();
  /**
   * document 上的事件处理器。
   *
   * 需要它是因为「连接看护」靠 visibilitychange / online 触发探活 ——
   * 如果 addEventListener 还是空壳，这条逻辑在测试里永远跑不到。
   */
  const handlers = new Map();
  const body = new El('body');
  const document = {
    createElement: (tag) => new El(tag),
    getElementById: (id) => {
      // 先找真实挂在 body 上的节点（页面里动态创建的那些），
      // 找不到再按需造一个 —— 这样 index.html 里的静态 id 也能用。
      const live = findById(body, id);
      if (live) return live;
      if (!ids.has(id)) {
        const node = new El('div');
        node.id = id;
        ids.set(id, node);
      }
      return ids.get(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, handler) => {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(handler);
    },
    /** 测试用：派发一个 document 事件，跑所有处理器。 */
    dispatch: (type) => {
      for (const handler of handlers.get(type) ?? []) handler({ type });
    },
    hidden: false,
    body,
    documentElement: new El('html'),
  };
  /**
   * 地址栏。视图同步（/jobs）依赖它：没有 location / history 的话，
   * 「刷新回到原来那一页」这条逻辑在测试里根本跑不到。
   */
  const location={hash:'',href:'http://127.0.0.1/',pathname:'/'}; // 模拟支持页面路径的本地地址栏。
  const updateLocation=(url)=>{
	const next=new URL(String(url??'/'),location.href); // 同源相对路径由浏览器解析。
	location.hash=next.hash; // 同时保留旧 hash 兼容测试。
	location.pathname=next.pathname; // 真实路径用于当前视图。
	location.href=next.href; // history API 也会更新完整 URL。
  };
  location.assign=(url)=>updateLocation(url); // 模拟页面级导航到 Vue 迁移入口。
  const windowHandlers = new Map();
  const window = {
    addEventListener: (type, handler) => {
      if (!windowHandlers.has(type)) windowHandlers.set(type, []);
      windowHandlers.get(type).push(handler);
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    location,
    history: {
      pushState: (_state, _title, url) => {
        updateLocation(url); // 浏览器 pushState 不会自动派发 popstate。
      },
      replaceState: (_state, _title, url) => {
        updateLocation(url); // 初始化和旧 hash 迁移使用 replaceState。
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    // 缩略图分批注水用；没有时 app.js 会退化为全量注入（正确性不依赖它）
    IntersectionObserver: IntersectionObserverStub,
    requestIdleCallback: (handler) => setTimeout(() => handler({ timeRemaining: () => 8 }), 0),
  };
  return {
    document,
    window,
    ids,
    location,
    dispatch: (type) => document.dispatch(type),
    /** 派发 window 级事件（hashchange / online…）。 */
    fireWindow: (type) => {
      for (const handler of windowHandlers.get(type) ?? []) handler({ type });
    },
  };
}

/**
 * 删掉 attachShadow，模拟旧 WebView / 极简嵌入环境。
 *
 * 返回恢复函数：prototype 上的方法删掉会影响同一个进程里的后续测试，
 * 所以谁删谁负责恢复。
 */
export function removeAttachShadow() {
  const saved = El.prototype.attachShadow;
  delete El.prototype.attachShadow;
  return () => {
    El.prototype.attachShadow = saved;
  };
}

/** 把假 DOM 装到全局，返回清理函数。 */
export function useDom({ withIntersectionObserver = true } = {}) {
  focusLog.length = 0;
  const { document, window, ids, location, fireWindow } = installDom();
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    history: globalThis.history,
    addEventListener: globalThis.addEventListener,
    IntersectionObserver: globalThis.IntersectionObserver,
  };
  globalThis.document = document;
  globalThis.window = window;
  globalThis.location = location;
  globalThis.history = window.history;
  // app.js 用 globalThis.addEventListener 注册 hashchange；Node 里没有，补一个
  globalThis.addEventListener = window.addEventListener;
  // 用 globalThis 而不是 window.X：app.js 里是 `typeof globalThis.IntersectionObserver`
  globalThis.IntersectionObserver = withIntersectionObserver ? IntersectionObserverStub : undefined;

  return {
    document,
    window,
    location,
    ids,
    focusLog,
    root: () => document.getElementById('app'),
    /** 派发 window 级事件（hashchange / online…）。 */
    fireWindow,
    cleanup: () => {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.location = saved.location;
      globalThis.history = saved.history;
      globalThis.addEventListener = saved.addEventListener;
      globalThis.IntersectionObserver = saved.IntersectionObserver;
    },
  };
}
