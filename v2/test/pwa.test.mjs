import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 「能不能安装成应用」的静态部分。
 *
 * 这一层最容易悄悄坏掉：manifest 少一个字段、sw 缓存了 /api、图标路径写错，
 * 页面照常能用，只是「安装」按钮不见了 —— 没人会发现。所以逐项钉住。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'web');
const read = (name) => readFileSync(join(WEB, name), 'utf8');

test('manifest：安装所需的字段齐全', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.ok(manifest.name, '要 name');
  assert.ok(manifest.short_name, '要 short_name（桌面图标下面显示它）');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone', 'standalone 才是独立窗口');
  assert.ok(manifest.icons?.length, '要图标，否则装不了');
  assert.ok(manifest.icons.every((icon) => icon.src && icon.sizes && icon.type));
  assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'), 'Android 需要 maskable 图标');
});

test('manifest：图标文件真实存在', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  for (const icon of manifest.icons) {
    const name = icon.src.replace(/^\//, '');
    assert.doesNotThrow(() => readFileSync(join(WEB, name)), `${name} 不存在`);
  }
});

test('index.html：声明了 manifest 与主题色', () => {
  const html = read('index.html');
  assert.match(html, /rel="manifest"\s+href="\/manifest\.webmanifest"/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /rel="icon"/);
});

test('sw：绝不缓存 /api —— 数据必须实时', () => {
  const sw = read('sw.js');
  assert.match(sw, /startsWith\('\/api\/'\)/, '要显式跳过 API');
  assert.doesNotMatch(sw, /cache\.addAll\(\[[^\]]*\/api/, '外壳预缓存里不许有 API');
});

test('sw：外壳用 network-first（改了代码要能立刻生效）', () => {
  const sw = read('sw.js');
  // 先 fetch 再回退 cache.match，就是这个顺序
  const fetchAt = sw.indexOf('fetch(request)');
  const cacheAt = sw.indexOf('caches.match(request)');
  assert.ok(fetchAt > 0 && cacheAt > fetchAt, 'network-first：fetch 在前，cache 兜底在后');
});

test('sw：有版本号，改外壳能清掉旧缓存', () => {
  const sw = read('sw.js');
  assert.match(sw, /const VERSION = '[^']+'/);
  assert.match(sw, /caches\.delete/, 'activate 里要清旧版本');
});