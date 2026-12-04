/**
 * scripts/_probe-overflow.mjs —— 用真实浏览器找「撑出容器」的元素。
 *
 * 起一个同源探针服务（把 127.0.0.1:5178 全量代理过来，再多挂 /__measure），
 * 用 Edge 无头打开探针页；探针页在 iframe 里加载应用，**逐个视图、逐个宽度**测量：
 * 元素的实际边界是否超出父容器的内容框（父容器自己会裁剪/滚动的不算）。
 */

import { createServer, request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const APP = { host: '127.0.0.1', port: 5178 };
const PROBE_PORT = 5299;

const HARNESS = `<!doctype html><html><head><meta charset="utf-8"><title>overflow-probe</title>
<style>body{margin:0;font:12px system-ui}iframe{border:1px solid #ccc;display:block}</style>
</head><body>
<div id="log">measuring…</div>
<iframe id="frame" src="/"></iframe>
<script>
const WIDTHS = [1920, 1440, 1024, 900, 768, 480, 375];
const VIEWS = ['default', 'board', 'calendar', 'jobs', 'resume', 'funnel', 'daily', 'settings'];
const results = [];
const frame = document.getElementById('frame');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function scan(doc, win) {
  const out = [];
  for (const el of doc.querySelectorAll('body *')) {
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const box = el.getBoundingClientRect();
    if (box.width === 0) continue;
    const parent = el.parentElement;
    if (!parent) continue;
    const pStyle = win.getComputedStyle(parent);
    if (/auto|scroll|hidden/.test(pStyle.overflowX)) continue;
    const pBox = parent.getBoundingClientRect();
    if (pBox.width === 0) continue;
    const over = Math.max(Math.round(box.right - pBox.right), Math.round(pBox.left - box.left));
    if (over > 1) {
      out.push({
        tag: el.tagName.toLowerCase(),
        cls: String(el.className || '').slice(0, 40),
        text: String(el.textContent || '').trim().slice(0, 30),
        over,
        parent: parent.tagName.toLowerCase() + '.' + String(parent.className || '').slice(0, 28),
      });
    }
  }
  return out;
}

(async () => {
  for (const width of WIDTHS) {
    for (const view of VIEWS) {
      frame.style.width = width + 'px';
      frame.style.height = '820px';
      await wait(700);
      const doc = frame.contentDocument;
      const win = frame.contentWindow;
      if (view !== 'default') {
        const tab = doc.querySelector('[data-view="' + view + '"]');
        if (!tab) continue;
        tab.click();
        await wait(700);
      }
      const found = scan(doc, win);
      // 比父容器更狠的一条：元素是否宽于视口本身（看板这类横向布局最容易）
      for (const el of doc.querySelectorAll('body *')) {
        const style = win.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (/auto|scroll/.test(style.overflowX)) continue;
        const box = el.getBoundingClientRect();
        if (box.width === 0) continue;
        const over = Math.round(box.right - win.innerWidth);
        if (over > 1 && box.width > win.innerWidth) {
          found.push({
            tag: el.tagName.toLowerCase(),
            cls: String(el.className || '').slice(0, 32),
            text: '宽于视口',
            over,
            parent: 'viewport',
          });
        }
      }
      // 日历格子单独量：内容是否被裁掉、日期数字是否跑出格子
      if (view === 'calendar') {
        for (const cell of doc.querySelectorAll('.cal-cell')) {
          const cBox = cell.getBoundingClientRect();
          const clipped = cell.scrollHeight - cell.clientHeight;
          if (clipped > 2) {
            found.push({ tag: 'button', cls: 'cal-cell', text: '格子内容被裁 ' + clipped + 'px', over: clipped, parent: 'grid' });
          }
          for (const child of cell.children) {
            const b = child.getBoundingClientRect();
            const out = Math.round(Math.max(b.bottom - cBox.bottom, cBox.top - b.top, b.right - cBox.right));
            if (out > 1) {
              found.push({
                tag: child.tagName.toLowerCase(),
                cls: String(child.className || ''),
                text: String(child.textContent || '').slice(0, 16),
                over: out,
                parent: 'cal-cell',
              });
            }
          }
        }
      }
      // 整页横向滚动也算「超出边框」
      const pageOver = doc.documentElement.scrollWidth - doc.documentElement.clientWidth;
      if (pageOver > 1) {
        found.push({ tag: 'html', cls: 'page', text: '整页横向滚动', over: pageOver, parent: 'document' });
      }
      // 顺带量一下「记一条」弹窗（弹窗最容易撑出屏幕）
      if (view === 'default') {
        const openBtn = doc.getElementById('open-add');
        if (openBtn) {
          openBtn.click();
          await wait(500);
          for (const item of scan(doc, win)) {
            if (item.cls.includes('dialog') || item.tag === 'dialog' || /dialog/.test(item.parent)) found.push(item);
          }
          const dialog = doc.querySelector('dialog[open]');
          if (dialog) {
            const dBox = dialog.getBoundingClientRect();
            const overflow = Math.round(dBox.right - doc.documentElement.clientWidth);
            if (overflow > 1) found.push({ tag: 'dialog', cls: 'add-dialog', text: '弹窗超出视口右边界', over: overflow, parent: 'viewport' });
          }
          const cancel = doc.getElementById('add-cancel');
          if (cancel) cancel.click();
          await wait(300);
        }
      }
      if (found.length) results.push({ width, view, found });
    }
  }
  document.getElementById('log').textContent = 'done';
  await fetch('/__report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(results) });
})();
</script></body></html>`;

const reports = [];

const server = createServer((req, res) => {
  if (req.url === '/__measure') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(HARNESS);
    return;
  }
  if (req.method === 'POST' && req.url === '/__report') {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      reports.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    return;
  }

  const proxy = httpRequest(
    { host: APP.host, port: APP.port, path: req.url, method: req.method, headers: req.headers },
    (upstream) => {
      res.writeHead(upstream.statusCode ?? 500, upstream.headers);
      upstream.pipe(res);
    },
  );
  proxy.on('error', () => {
    res.writeHead(502);
    res.end('proxy error');
  });
  req.pipe(proxy);
});

server.listen(PROBE_PORT, '127.0.0.1', async () => {
  console.log(`探针 http://127.0.0.1:${PROBE_PORT}/__measure（代理 127.0.0.1:${APP.port}）`);

  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  mkdirSync('build/probes/edge-profile', { recursive: true });
  const child = spawn(
    edge,
    ['--headless=new', '--disable-gpu', '--no-first-run', '--user-data-dir=build/probes/edge-profile', `http://127.0.0.1:${PROBE_PORT}/__measure`],
    { stdio: 'ignore', windowsHide: true },
  );

  const started = Date.now();
  while (!reports.length && Date.now() - started < 180000) {
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();

  if (!reports.length) {
    console.log('❌ 浏览器没有回传结果（超时）');
    server.close();
    return;
  }

  const results = JSON.parse(reports[0]);
  let total = 0;
  for (const entry of results) {
    const real = entry.found.filter((item) => !item.error);
    total += real.length;
    console.log(`\n=== ${entry.width}px · ${entry.view}：${real.length} 处 ===`);
    for (const item of real.slice(0, 10)) {
      console.log(`  ${`${item.tag}.${item.cls}`.padEnd(30)} 超出 ${String(item.over).padStart(3)}px  父级 ${item.parent}  「${item.text}」`);
    }
    if (real.length > 10) console.log(`  …还有 ${real.length - 10} 处`);
  }
  console.log(`\n合计 ${total} 处溢出`);
  server.close();
});