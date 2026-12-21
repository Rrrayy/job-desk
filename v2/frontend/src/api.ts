import type { ApplicationState, InterviewState } from './types';

export interface StudyImportPreviewCard {
	sourceQuestion: string;
	question: string;
	answer: string;
	explanation: string;
	followUps: string[];
	pitfalls: string;
	example: string;
	category: string;
	tags: string[];
	source: string;
	difficulty: string;
	sourceLine?: number;
	duplicateLines?: number[];
	fieldWarnings?: string[];
	importStatus: '待导入' | '已有题目' | '已归档' | '文件内重复';
}

export async function previewStudyImport(markdown: string, filename: string, signal?: AbortSignal): Promise<{ cards: StudyImportPreviewCard[]; totalCount: number; uniqueCount: number; duplicates: string[]; filename: string }> {
	const response = await fetch('/api/interviews/import-preview', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ markdown, filename }),
		signal,
	});
	if (!response.ok) {
		const payload = await response.json().catch(() => null) as { error?: string } | null;
		throw new Error(payload?.error ?? `解析题库失败（HTTP ${response.status}）`);
	}
	return response.json() as Promise<{ cards: StudyImportPreviewCard[]; totalCount: number; uniqueCount: number; duplicates: string[]; filename: string }>;
}

export async function loadApplicationState(signal?: AbortSignal): Promise<ApplicationState> {
	const response = await fetch('/api/state', { signal });
	if (!response.ok) {
		throw new Error(`读取求职数据失败（HTTP ${response.status}）`);
	}
	return response.json() as Promise<ApplicationState>;
}

export async function loadInterviewState(signal?: AbortSignal): Promise<InterviewState> {
	const response = await fetch('/api/interviews', { signal });
	if (!response.ok) throw new Error(`读取面试资料失败（HTTP ${response.status}）`);
	return response.json() as Promise<InterviewState>;
}

export async function saveInterviewEvent(event: Record<string, unknown>, signal?: AbortSignal): Promise<{ interviews: InterviewState; importResult?: { added: number; skipped: number }; interviewResult?: { marked: number; linked: number; scheduled: number; added: number } }> {
	const response = await fetch('/api/events', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(event),
		signal,
	});
	if (!response.ok) {
		const payload = await response.json().catch(() => null) as { error?: string } | null;
		throw new Error(payload?.error ?? `保存面试资料失败（HTTP ${response.status}）`);
	}
	return response.json() as Promise<{ interviews: InterviewState; importResult?: { added: number; skipped: number }; interviewResult?: { marked: number; linked: number; scheduled: number; added: number } }>;
}

export async function saveApplicationEvent(
	event: { type: 'capture'; appId: string; contacted: true; data: { original?:string; jd?:string; company: string; title: string; city?: string; salary?: string; url?: string; channel: string } } | { type: 'transition'; appId: string; to: string } | { type: 'stageCorrection'; appId: string; to: string; stageVersion: number; undo?: boolean } | { type: 'applicationDelete' | 'applicationRestore'; appId: string; stageVersion: number } | { type: 'note'; appId: string; data: { text: string } } | { type: 'schedule'; appId: string; data: { at: string } },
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
