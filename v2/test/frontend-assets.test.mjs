import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listFrontendAssets } from '../scripts/frontend-assets.mjs';

test('Vue 发行资源按稳定相对路径递归收集', () => {
	const directory = mkdtempSync(join(tmpdir(), 'jobdesk-vue-assets-'));
	try {
		mkdirSync(join(directory, 'assets', 'nested'), { recursive: true });
		writeFileSync(join(directory, 'index.html'), 'entry', 'utf8');
		writeFileSync(join(directory, 'assets', 'app.js'), 'script', 'utf8');
		writeFileSync(join(directory, 'assets', 'nested', 'view.css'), 'style', 'utf8');
		assert.deepEqual(listFrontendAssets(directory), ['assets/app.js', 'assets/nested/view.css', 'index.html']);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
