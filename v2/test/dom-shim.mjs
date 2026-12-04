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

  focus() {}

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
   * 地址栏。视图同步（#/jobs）依赖它：没有 location / history 的话，
   * 「刷新回到原来那一页」这条逻辑在测试里根本跑不到。
   */
  const location = { hash: '', href: 'http://127.0.0.1/', pathname: '/' };
  /** '#/jobs' 这种写法要能被 history 接受 */
  const normalizeHash = (url) => {
    const text = String(url ?? '');
    return text.startsWith('#') ? text : `#${text}`;
  };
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
        location.hash = normalizeHash(url);
        for (const handler of windowHandlers.get('hashchange') ?? []) handler({ type: 'hashchange' });
      },
      replaceState: (_state, _title, url) => {
        location.hash = normalizeHash(url);
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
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

/** 把假 DOM 装到全局，返回清理函数。 */
export function useDom() {
  const { document, window, ids, location, fireWindow } = installDom();
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    history: globalThis.history,
    addEventListener: globalThis.addEventListener,
  };
  globalThis.document = document;
  globalThis.window = window;
  globalThis.location = location;
  globalThis.history = window.history;
  // app.js 用 globalThis.addEventListener 注册 hashchange；Node 里没有，补一个
  globalThis.addEventListener = window.addEventListener;

  return {
    document,
    window,
    location,
    ids,
    root: () => document.getElementById('app'),
    /** 派发 window 级事件（hashchange / online…）。 */
    fireWindow,
    cleanup: () => {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.location = saved.location;
      globalThis.history = saved.history;
      globalThis.addEventListener = saved.addEventListener;
    },
  };
}