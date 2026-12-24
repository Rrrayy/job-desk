import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

test('共享动效标明 Animate.css 来源并保留 MIT 许可', () => {
	const styles = read('web/styles.css');
	assert.match(styles, /Animate\.css 4\.1\.1/);
	assert.match(styles, /https:\/\/animate\.style/);
	assert.match(styles, /Copyright \(c\) 2020 Daniel Eden/);
	for (const name of ['fadeIn', 'fadeInUp', 'zoomIn', 'shakeX', 'pulse']) assert.match(styles, new RegExp(`@keyframes jd-${name}`));
});

test('动效随操作目标触发，覆盖迁移页和旧工作台的主要操作', () => {
	const styles = read('web/styles.css');
	const app = read('web/app.js');
	const interview = read('frontend/src/views/InterviewView.vue');
	assert.match(styles, /\.review-ratings[\s\S]*animation:jd-fadeIn/);
	assert.match(styles, /dialog\[open\]/);
	assert.match(styles, /\.bars \.bar \.fill[\s\S]*animation:jd-grow/);
	assert.match(app, /view\.classList\.add\('page-arrival'\)/);
	assert.match(interview, /:key="active_review_card\.id" class="review-question"/);
});

test('减少动态效果和打印模式关闭动画及过渡', () => {
	const styles = read('web/styles.css');
	assert.match(styles, /@media \(prefers-reduced-motion:reduce\),print/);
	assert.match(styles, /animation:none!important/);
	assert.match(styles, /transition:none!important/);
});

test('前端动效在本地打包且 Service Worker 更新外壳缓存版本', () => {
	const styles = read('web/styles.css');
	const service_worker = read('web/sw.js');
	assert.match(styles, /@keyframes jd-fadeIn/);
	assert.match(service_worker, /v3\.4\.3-shell-unify-1/);
	assert.doesNotMatch(styles, /https:\/\/(?:cdnjs|unpkg)\.com/);
});
