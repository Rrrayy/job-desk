import type { ApplicationState } from './types';

export async function loadApplicationState(signal?: AbortSignal): Promise<ApplicationState> {
	const response = await fetch('/api/state', { signal });
	if (!response.ok) {
		throw new Error(`读取求职数据失败（HTTP ${response.status}）`);
	}
	return response.json() as Promise<ApplicationState>;
}

export async function saveApplicationEvent(
	event: { type: 'transition'; appId: string; to: string } | { type: 'stageCorrection'; appId: string; to: string; stageVersion: number; undo?: boolean } | { type: 'applicationDelete' | 'applicationRestore'; appId: string; stageVersion: number } | { type: 'note'; appId: string; data: { text: string } } | { type: 'schedule'; appId: string; data: { at: string } },
	signal?: AbortSignal,
): Promise<ApplicationState> {
	const response = await fetch('/api/events', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(event),
		signal,
	});
	if (!response.ok) {
		const payload = await response.json().catch(() => null) as { error?: string } | null;
		throw new Error(payload?.error ?? `保存求职记录失败（HTTP ${response.status}）`);
	}
	return response.json() as Promise<ApplicationState>;
}

export function legacyPage(path: string): string {
	const safe_path = path.replace(/^\/+|\/+$/g, '');
	return import.meta.env.DEV
		? `http://127.0.0.1:${import.meta.env.VITE_JOBDESK_API_PORT}/${safe_path}`
		: `/${safe_path}`;
}
