/**
 * core/resume-store.mjs —— 「我的简历」：最多 5 份，导入 / 编辑 / 删除。
 *
 * 为什么固定 5 份：简历的价值在精不在多。真正的痛点不是「存不下」，
 * 而是「二十份简历里分不清哪份是投这家的」——所以给一个明确上限，
 * 到顶时逼用户做取舍，而不是无限膨胀。
 *
 * 正文唯一来源是 markdown：导入的四种格式都收敛到它，导出也从它渲染。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { RESUME_LAYOUTS } from './resume-layouts.mjs';
import { join } from 'node:path';

/** 最多几份 */
export const MAX_RESUMES = 5;

/** 支持的导入格式 */
export const IMPORT_FORMATS = ['md', 'markdown', 'txt', 'html', 'htm', 'docx', 'pdf'];

export class ResumeLimitError extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = 'ResumeLimitError';
    this.detail = detail;
  }
}

function storeFile(dataDir) {
  return join(dataDir, 'resumes', 'mine.json');
}

/** 读全部简历；文件坏了就当空的，不让一个坏文件把功能锁死。 */
export function readMine(dataDir) {
  const file = storeFile(dataDir);
  if (!existsSync(file)) return { version: 1, resumes: [] };
  try {
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const resumes = Array.isArray(value?.resumes) ? value.resumes : [];
    return { version: 1, resumes: resumes.filter((item) => item && typeof item.markdown === 'string') };
  } catch {
    return { version: 1, resumes: [] };
  }
}

export function writeMine(dataDir, store) {
  const file = storeFile(dataDir);
  mkdirSync(join(dataDir, 'resumes'), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ version: 1, resumes: store.resumes }, null, 2)}\n`, 'utf8');
  return store;
}

/** 生成一个稳定可读的 id：时间 + 随机，避免纯时间戳撞车。 */
function newId() {
  return `r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** 从 markdown 里猜个标题（第一条一级标题或第一行）。 */
export function guessTitle(markdown) {
  const first = String(markdown ?? '').trim().split('\n')[0] ?? '';
  const heading = first.replace(/^#+\s*/, '').trim();
  return (heading || '未命名简历').slice(0, 40);
}

/**
 * 新增一份简历。
 *
 * 到上限时抛 ResumeLimitError，并在 detail 里带上「最久没改的那份」，
 * 让界面能直接建议「删掉它」——而不是只说一句「满了」。
 */
export function addResume(dataDir, { title, markdown, source = 'manual', importedFrom = '', layout = 'classic' }, { now = new Date() } = {}) {
  const store = readMine(dataDir);
  const text = String(markdown ?? '').trim();
  if (!text) throw new Error('简历内容不能为空');

  if (store.resumes.length >= MAX_RESUMES) {
    const oldest = [...store.resumes].sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))[0];
    throw new ResumeLimitError(
      `最多只能存 ${MAX_RESUMES} 份简历。先删掉一份再导入 —— 比如「${oldest?.title ?? '最早那份'}」已经很久没改了。`,
      { limit: MAX_RESUMES, oldest: oldest ? { id: oldest.id, title: oldest.title, updatedAt: oldest.updatedAt } : null },
    );
  }

  const resume = {
    id: newId(),
    title: String(title ?? '').trim() || guessTitle(text),
    markdown: text,
    source,
    importedFrom,
    layout: RESUME_LAYOUTS.some((item) => item.key === layout) ? layout : 'classic',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  store.resumes.push(resume);
  writeMine(dataDir, store);
  return resume;
}

/** 改标题或正文。 */
export function updateResume(dataDir, id, patch, { now = new Date() } = {}) {
  const store = readMine(dataDir);
  const index = store.resumes.findIndex((item) => item.id === id);
  if (index === -1) throw new Error(`找不到这份简历：${id}`);

  const next = { ...store.resumes[index] };
  if (typeof patch.title === 'string' && patch.title.trim()) next.title = patch.title.trim().slice(0, 40);
  if (typeof patch.layout === 'string' && RESUME_LAYOUTS.some((item) => item.key === patch.layout)) {
    next.layout = patch.layout;
  }
  if (typeof patch.markdown === 'string') {
    const text = patch.markdown.trim();
    if (!text) throw new Error('简历内容不能为空（要清空请直接删除这份）');
    next.markdown = text;
  }
  next.updatedAt = now.toISOString();
  store.resumes[index] = next;
  writeMine(dataDir, store);
  return next;
}

/** 删一份。 */
export function removeResume(dataDir, id) {
  const store = readMine(dataDir);
  const index = store.resumes.findIndex((item) => item.id === id);
  if (index === -1) throw new Error(`找不到这份简历：${id}`);
  const [removed] = store.resumes.splice(index, 1);
  writeMine(dataDir, store);
  return removed;
}

/** 按 id 取一份。 */
export function findResume(dataDir, id) {
  return readMine(dataDir).resumes.find((item) => item.id === id) ?? null;
}