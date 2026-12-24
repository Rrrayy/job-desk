import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (path) => readFileSync(join(process.cwd(), path), 'utf8');

test('主导航使用同一 Vue 路由并承载旧版业务页', () => {
	const router = read('frontend/src/router.ts');
	const shell = read('frontend/src/App.vue');
	const legacy_view = read('frontend/src/views/LegacyPageView.vue');
	const legacy_app = read('web/app.js');
	const server = read('server.mjs');
	assert.match(router, /const legacy_routes = \['today', 'jobs', 'calendar', 'resume', 'daily', 'settings'\]/);
	assert.match(shell, /<RouterLink class="nav-item" to="\/today"/);
	assert.match(shell, /<RouterLink class="nav-item" to="\/calendar"/);
	assert.match(shell, /<RouterView v-slot=/);
	assert.match(legacy_view, /legacyPage\(page_path\.value, true, \{ job: typeof route\.query\.job === 'string' \? route\.query\.job : undefined \}\)/);
	assert.match(legacy_view, /target\.searchParams\.get\('job'\)/); // 岗位简历流程的岗位编号经外壳路由进入地址栏。
	assert.match(legacy_app, /type: 'jobdesk:navigate'/);
	assert.match(legacy_app, /restoreJobResumeFromLocation/); // 嵌入页面重载后按地址栏岗位编号恢复流程上下文。
	assert.match(server, /url\.searchParams\.get\('embedded'\) === '1'/);
});

test('嵌入页面不重复显示旧版侧栏和标题栏', () => {
	const document = read('web/index.html');
	const styles = read('web/styles.css');
	assert.match(document, /classList\.add\('legacy-embedded'\)/);
	assert.match(styles, /html\.legacy-embedded \.shell>\.rail/);
	assert.match(styles, /html\.legacy-embedded \.shell>\.main>\.page-head/);
});
