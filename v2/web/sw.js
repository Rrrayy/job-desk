/**
 * web/sw.js —— 让网页能被「安装」成应用，并在地服务短暂停摆时还能打开。
 *
 * 两条原则，都在这里写死：
 * 1. **不碰 /api/**：数据必须实时，缓存一个岗位池或待办列表比打不开更糟。
 * 2. **外壳用 network-first**：这是本机服务，网络几乎总是可用；先拿新的，
 *    拿不到才回退缓存。反过来（cache-first）会导致改完代码刷新还是旧界面，
 *    那种「改了没生效」最难排查。
 *
 * 缓存版本号：改了 shell 文件就 bump 一次，旧缓存会被清掉。
 */

const VERSION = 'v3.4.3-shell-unify-1'; // 两套入口导航统一后清理旧页面外壳缓存。
const SHELL_CACHE = `jobdesk-shell-${VERSION}`;
const PAGE_ROUTES = ['today', 'board', 'calendar', 'jobs', 'funnel', 'interviews', 'resume', 'daily', 'settings'];
const SHELL_FILES = ['/', '/index.html', ...PAGE_ROUTES.flatMap((route) => [`/${route}`, `/${route}?embedded=1`]), '/app.js', '/styles.css', '/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // 只接管自己这一个源的 GET；API、外链一律不管
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        // 只缓存成功的同源响应
        if (response.ok) {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then((cached) => cached ?? caches.match('/')),
      ),
  );
});
