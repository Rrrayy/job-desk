import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const api_port = Number(process.env.JOBDESK_DEV_API_PORT ?? 5178);
const frontend_port = Number(process.env.JOBDESK_DEV_PORT ?? 5173);
const api_server = spawn(process.execPath, ['bin/jobdesk.mjs', 'serve', '--port', String(api_port)], {
	cwd: root,
	stdio: 'inherit',
});

let vite_server = null;
let stopping = false;

async function waitForApi() {
	const deadline = Date.now() + 15000;
	while (Date.now() < deadline) {
		if (api_server.exitCode !== null) throw new Error('本机 API 服务提前退出');
		try {
			const response = await fetch(`http://127.0.0.1:${api_port}/api/state`);
			if (response.ok) return;
		} catch {
			/* 服务启动中的短暂连接失败会自动重试。 */
		}
		await new Promise((resolve_promise) => setTimeout(resolve_promise, 200));
	}
	throw new Error('等待本机 API 服务超时');
}

async function stop(exit_code = 0) {
	if (stopping) return;
	stopping = true;
	if (vite_server) await vite_server.close();
	if (api_server.exitCode === null) api_server.kill();
	process.exitCode = exit_code;
}

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
api_server.once('exit', (code) => {
	if (!stopping) void stop(code ?? 1);
});

try {
	await waitForApi();
	vite_server = await createServer({ configFile: resolve(root, 'frontend/vite.config.ts') });
	await vite_server.listen();
	console.log(`\nVue 迁移预览：http://127.0.0.1:${frontend_port}/_vue/funnel`);
	console.log(`旧版工作台：http://127.0.0.1:${api_port}/`);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	await stop(1);
}
