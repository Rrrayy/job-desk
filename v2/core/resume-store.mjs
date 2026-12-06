/**
 * core/resume-store.mjs —— 「我的简历」：最多 20 份，导入 / 编辑 / 删除。
 *
 * 为什么有上限：简历的价值在精不在多。真正的痛点不是「存不下」，
 * 而是「二十份简历里分不清哪份是投这家的」——所以给一个明确上限，
 * 到顶时逼用户做取舍，而不是无限膨胀。
 *
 * 上限从 5 提到 20（R3）：模板库有 12 个方向，各套用一次就到顶的话，
 * 「模板库」会立刻变成「删旧简历」的界面。20 份 ≈ 12 个方向 + 几份针对具体岗位的手改版，
 * 仍然有取舍压力，但不至于一碰就撞墙。
 *
 * 旧档案使用 Markdown，新档案由结构化文档生成 Markdown 供兼容接口使用。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { RESUME_LAYOUTS } from './resume-layouts.mjs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto'; // 为每次原子写入生成独立暂存路径。
import { documentMarkdown, normalizeDocument } from './resume-document.mjs'; // 维护结构化内容和兼容文本。

/** 最多几份（模板库要放得下 12 个方向，改这一个常量就够）。 */
export const MAX_RESUMES = 20;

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
export function readMine(dataDir,{strict=false}={}) {
  const file = storeFile(dataDir);
  if (!existsSync(file)) return { version: 1, resumes: [] };
  try {
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
	if(strict&&(!Array.isArray(value?.resumes)||value.resumes.some((item)=>!item||typeof item.markdown!=='string'))) throw new Error('简历档案无法读取'); // 写入前验证全部记录可读。
    const resumes = Array.isArray(value?.resumes) ? value.resumes : [];
    return { version: 1, resumes: resumes.filter((item) => item && typeof item.markdown === 'string') };
  } catch {
	if(strict) throw new Error('本地简历档案无法读取，请检查文件后重试'); // 避免把损坏档案当成空列表覆盖。
    return { version: 1, resumes: [] };
  }
}

export function writeMine(dataDir, store) {
  const file = storeFile(dataDir);
  mkdirSync(join(dataDir, 'resumes'), { recursive: true });
	const temporary=`${file}.${randomUUID()}.tmp`; // 在同一目录暂存新版本。
	try{
		writeFileSync(temporary,`${JSON.stringify({version:1,resumes:store.resumes},null,2)}\n`,'utf8'); // 写完整档案。
		renameSync(temporary,file); // 一次替换已保存的档案。
	}finally{
		rmSync(temporary,{force:true}); // 清理写入中断时留下的暂存文件。
	}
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
export function addResume(dataDir, { title, markdown, source = 'manual', importedFrom = '', layout = 'classic', document, originalMarkdown }, { now = new Date() } = {}) {
	const store=readMine(dataDir,{strict:true}); // 只有读到完整档案才允许新增。
	const model=document===undefined?undefined:normalizeDocument(document); // 允许空白结构化草稿。
	const text=model?documentMarkdown(model):String(markdown??'').trim(); // 为旧调用方写出正文文本。
	if(!model&&!text) throw new Error('简历内容不能为空'); // 保留旧接口的输入校验。

  if (store.resumes.length >= MAX_RESUMES) {
    const oldest = [...store.resumes].sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))[0];
    throw new ResumeLimitError(
      `最多只能存 ${MAX_RESUMES} 份简历。先删掉一份再导入 —— 比如「${oldest?.title ?? '最早那份'}」已经很久没改了。`,
      { limit: MAX_RESUMES, oldest: oldest ? { id: oldest.id, title: oldest.title, updatedAt: oldest.updatedAt } : null },
    );
  }

  const resume = {
    id: newId(),
    title: String(title ?? '').trim().slice(0,40) || guessTitle(text),
    markdown: text,
    source,
    importedFrom,
    layout: RESUME_LAYOUTS.some((item) => item.key === layout) ? layout : 'classic',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
	if(model) resume.document=model; // 持久化字段、章节和样式。
	if(typeof originalMarkdown==='string') resume.originalMarkdown=originalMarkdown; // 保留导入或复制时的原文。
  store.resumes.push(resume);
  writeMine(dataDir, store);
  return resume;
}

/** 改标题或正文。 */
export function updateResume(dataDir, id, patch, { now = new Date() } = {}) {
	const store=readMine(dataDir,{strict:true}); // 写入前保留可恢复的现有文件。
  const index = store.resumes.findIndex((item) => item.id === id);
  if (index === -1) throw new Error(`找不到这份简历：${id}`);

  const next = { ...store.resumes[index] };
	if(patch.expectedUpdatedAt!==undefined&&patch.expectedUpdatedAt!==next.updatedAt){
		const error=new Error('此简历已在另一处更新，可以另存当前副本'); // 避免另一窗口的草稿被覆盖。
		error.name='ResumeConflictError'; // 让 API 区分冲突与参数错误。
		throw error; // 由界面保留本地编辑。
	}
  if (typeof patch.title === 'string' && patch.title.trim()) next.title = patch.title.trim().slice(0, 40);
  if (typeof patch.layout === 'string' && RESUME_LAYOUTS.some((item) => item.key === patch.layout)) {
    next.layout = patch.layout;
  }
  if (typeof patch.markdown === 'string') {
    const text = patch.markdown.trim();
    if (!text) throw new Error('简历内容不能为空（要清空请直接删除这份）');
    next.markdown = text;
		if(next.document) delete next.document; // 显式 Markdown 更新继续使用旧版输入。
  }
	if(patch.document!==undefined){
		if(!next.document&&next.originalMarkdown===undefined) next.originalMarkdown=store.resumes[index].markdown; // 首次迁移保留逐字原文。
		next.document=normalizeDocument(patch.document); // 校验待保存的文档版本。
		next.markdown=documentMarkdown(next.document); // 同步旧接口读取的文字。
	}
	const previous_time=Date.parse(next.updatedAt); // 让同一毫秒内的连续编辑也有不同版本。
	next.updatedAt=new Date(Math.max(now.getTime(),Number.isFinite(previous_time)?previous_time+1:0)).toISOString(); // 并发比较需要单调递增的保存标记。
  store.resumes[index] = next;
  writeMine(dataDir, store);
  return next;
}

/** 删一份。 */
export function removeResume(dataDir, id) {
	const store=readMine(dataDir,{strict:true}); // 删除也不能覆盖读取失败的文件。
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
