import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const frontend_root = dirname(fileURLToPath(import.meta.url));
const api_port = Number(process.env.JOBDESK_DEV_API_PORT ?? 5178);
const frontend_port = Number(process.env.JOBDESK_DEV_PORT ?? 5173);

export default defineConfig({
	root: frontend_root,
	base: '/_vue/',
	publicDir: false,
	define: {
		'import.meta.env.VITE_JOBDESK_API_PORT': JSON.stringify(api_port),
	},
	plugins: [vue()],
	server: {
		host: '127.0.0.1',
		port: frontend_port,
		strictPort: true,
		proxy: {
			'/api': `http://127.0.0.1:${api_port}`,
			'/icon.svg': `http://127.0.0.1:${api_port}`,
			'/manifest.webmanifest': `http://127.0.0.1:${api_port}`,
		},
	},
	build: {
		outDir: resolve(frontend_root, '../build/frontend'),
		emptyOutDir: true,
		sourcemap: false,
	},
});
