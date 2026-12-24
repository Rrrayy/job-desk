import type { ApplicationState, InterviewState } from './types';

export interface StudyImportPreviewCard {
	sourceId?: string;
	sourceQuestion: string;
	question: string;
	answer: string;
	explanation: string;
	followUps: string[];
	pitfalls: string;
	example: string;
	category: string;
	categories?: string[];
	companies?: string[];
	tags: string[];
	source: string;
	difficulty: string;
	sourceLine?: number;
	duplicateLines?: number[];
	fieldWarnings?: string[];
	importStatus: '待导入' | '已有题目' | '已归档' | '文件内重复';
}

export interface InterviewImportSuggestion {
	sourceId: string;
	categories: string[];
	duplicateOf: { kind: 'import' | 'active' | 'archived'; sourceId: string; question: string } | null;
	reason: string;
	confidence: number;
}

export async function assistStudyImport(markdown: string, sourceIds: string[], signal?: AbortSignal): Promise<{ model: string; suggestions: InterviewImportSuggestion[] }> {
	const response = await fetch('/api/interviews/import-assist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ markdown, sourceIds }), signal });
	if (!response.ok) {
		const payload = await response.json().catch(() => null) as { error?: string } | null;
		throw new Error(payload?.error ?? `AI 整理建议失败（HTTP ${response.status}）`);
	}
	return response.json() as Promise<{ model: string; suggestions: InterviewImportSuggestion[] }>;
}

export interface JobPrepSuggestion {
	model: string;
	job: { company: string; title: string; stage: string };
	sources: Array<{ id: string; type: string; label: string }>;
	focus: Array<{ topic: string; why: string; sourceIds: string[] }>;
	questions: Array<{ question: string; sourceIds: string[] }>;
	plan: Array<{ title: string; minutes: number; sourceIds: string[] }>;
}

export async function generateJobPrep(appId: string, signal?: AbortSignal): Promise<JobPrepSuggestion> {
	const response = await fetch('/api/interviews/job-prep', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ appId }), signal });
	if (!response.ok) {
		const payload = await response.json().catch(() => null) as { error?: string } | null;
		throw new Error(payload?.error ?? `生成岗位准备建议失败（HTTP ${response.status}）`);
	}
	return response.json() as Promise<JobPrepSuggestion>;
}

export async function saveJobPrepTasks(appId: string, requestId: string, plans: Array<{ title: string; minutes: number; sources: string[] }>, signal?: AbortSignal): Promise<{ saved: number; replayed?: boolean }> {
	const response = await fetch('/api/interviews/job-prep/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ appId, requestId, plans }), signal });
	if (!response.ok) {
		const payload = await response.json().catch(() => null) as { error?: string } | null;
		throw new Error(payload?.error ?? `保存准备任务失败（HTTP ${response.status}）`);
	}
	return response.json() as Promise<{ saved: number; replayed?: boolean }>;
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

export async function saveInterviewEvent(event: Record<string, unknown>, signal?: AbortSignal): Promise<{ interviews: InterviewState; importResult?: { added: number; linked?: number; skipped: number }; interviewResult?: { marked: number; linked: number; scheduled: number; added: number } }> {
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
	return response.json() as Promise<{ interviews: InterviewState; importResult?: { added: number; linked?: number; skipped: number }; interviewResult?: { marked: number; linked: number; scheduled: number; added: number } }>;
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

export function legacyPage(path: string, embedded = false, params: Record<string, string | undefined> = {}): string {
	const safe_path = path.replace(/^\/+|\/+$/g, '');
	const page_url = import.meta.env.DEV
		? `http://127.0.0.1:${import.meta.env.VITE_JOBDESK_API_PORT}/${safe_path}`
		: `/${safe_path}`;
	const query = new URLSearchParams();
	if (embedded) query.set('embedded', '1');
	for (const [key, value] of Object.entries(params)) {
		if (value) query.set(key, value); // 只透传白名单里的页面上下文，例如岗位简历流程的 job。
	}
	const search = query.toString();
	return search ? `${page_url}?${search}` : page_url;
}
