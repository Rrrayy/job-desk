/**
 * core/resume-store.mjs —— 「我的简历」：20 份在用简历，归档和回收站独立计数。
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

export function resumeShelf(item){
	return item.deletedAt?'trash':item.archivedAt?'archived':'resumes'; // 旧档案没有状态字段，继续视为在用。
}

export function activeResumeCount(data_dir){
	return readMine(data_dir).resumes.filter((item)=>resumeShelf(item)==='resumes').length; // 归档和回收站不占在用名额。
}

function checkResumeLimit(resumes){
	const active=resumes.filter((item)=>resumeShelf(item)==='resumes'); // 创建和恢复按同一规则计算容量。
	if(active.length<MAX_RESUMES) return; // 还有位置，可继续保存。
	const oldest=[...active].sort((left,right)=>String(left.updatedAt).localeCompare(String(right.updatedAt)))[0]; // 给出可归档的旧版本。
	throw new ResumeLimitError(
		`最多只能存 ${MAX_RESUMES} 份在用简历。可先归档一份，比如「${oldest.title}」。`,
		{limit:MAX_RESUMES,oldest:{id:oldest.id,title:oldest.title,updatedAt:oldest.updatedAt}},
	);
}

function nextResumeRevision(resume,now){
	const previous_time=Date.parse(resume.updatedAt); // 内容和状态变更都要产生独立的修订版本。
	return new Date(Math.max(now.getTime(),Number.isFinite(previous_time)?previous_time+1:0)).toISOString(); // 兼容同毫秒编辑与缺失旧时间。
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
 * 到上限时带上可归档的旧版本。
 */
export function addResume(dataDir, { title, markdown, source = 'manual', importedFrom = '', layout = 'classic', document, originalMarkdown, jobTarget }, { now = new Date() } = {}) {
	const store=readMine(dataDir,{strict:true}); // 只有读到完整档案才允许新增。
	const model=document===undefined?undefined:normalizeDocument(document); // 允许空白结构化草稿。
	const text=model?documentMarkdown(model):String(markdown??'').trim(); // 为旧调用方写出正文文本。
	if(!model&&!text) throw new Error('简历内容不能为空'); // 保留旧接口的输入校验。

	checkResumeLimit(store.resumes); // 仅在用简历占用名额。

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
	if(jobTarget) resume.jobTarget=jobTarget; // 岗位身份与正文一起持久化。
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
	if(resumeShelf(next)!=='resumes') throw Object.assign(new Error('请先把简历恢复为在用，再继续编辑'),{name:'ResumeConflictError'}); // 隐藏稿件不能被旧标签页修改。
	if(patch.expectedUpdatedAt!==undefined&&patch.expectedUpdatedAt!==next.updatedAt){
		const error=new Error('此简历已在另一处更新，可以另存当前副本'); // 避免另一窗口的草稿被覆盖。
		error.name='ResumeConflictError'; // 让 API 区分冲突与参数错误。
		throw error; // 由界面保留本地编辑。
	}
	const was_sample=next.document?.sampleDraft===true; // 确认前一直保留示例标记。
	if(was_sample&&typeof patch.markdown==='string'&&patch.document===undefined) throw new Error('请在简历编辑器中修改示例稿'); // 纯文本更新无法保留示例状态。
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
		if(was_sample&&patch.reviewSample!==true) next.document.sampleDraft=true; // 普通保存不能清除示例标记。
		if(was_sample&&patch.reviewSample===true) delete next.document.sampleDraft; // 按用户确认转为正式稿。
		next.markdown=documentMarkdown(next.document); // 同步旧接口读取的文字。
	}
	next.updatedAt=nextResumeRevision(next,now); // 并发比较需要单调递增的保存标记。
  store.resumes[index] = next;
  writeMine(dataDir, store);
  return next;
}

export function moveResume(data_dir,id,action,{expectedUpdatedAt,now=new Date()}={}){
	const store=readMine(data_dir,{strict:true}); // 同一次原子写入保存状态与原档案。
	const index=store.resumes.findIndex((item)=>item.id===id); // 按稳定 ID 定位档案。
	if(index<0) throw Object.assign(new Error('找不到这份简历'),{status:404}); // 档案可能从其他备份中移除。
	const current=store.resumes[index]; // 保留 Markdown、版式和投递关联。
	const shelf=resumeShelf(current); // 同一档案在任意时刻只显示在一个位置。
	if((action==='delete'&&shelf==='trash')||(action==='archive'&&shelf==='archived')||(action==='restore'&&shelf!=='trash')||(action==='unarchive'&&shelf==='resumes')) return current; // 已完成的操作可以安全重试。
	if(expectedUpdatedAt!==undefined&&expectedUpdatedAt!==current.updatedAt) throw Object.assign(new Error('简历状态或内容已在别处更新，请刷新后重试'),{status:409}); // 陈旧页面不能移走新版本。
	if(shelf==='trash'&&action!=='restore') throw Object.assign(new Error('请先从回收站恢复这份简历'),{status:409}); // 回收站恢复到删除前的位置。
	const resume={...current,updatedAt:nextResumeRevision(current,now)}; // 更新版本以拒绝旧编辑器写入。
	if(action==='archive') resume.archivedAt=resume.updatedAt; // 归档保留稿件内容。
	if(action==='delete') resume.deletedAt=resume.updatedAt; // 移到回收站，记住此前的归档状态。
	if(action==='unarchive'||(action==='restore'&&!resume.archivedAt)) checkResumeLimit(store.resumes); // 恢复到在用必须有空位。
	if(action==='restore') delete resume.deletedAt; // 已归档的稿件恢复到归档。
	if(action==='unarchive') delete resume.archivedAt; // 恢复为在用。
	store.resumes[index]=resume; // 原 ID 保持连续。
	writeMine(data_dir,store); // 成功后才对外显示新状态。
	return resume; // 调用方可用同一份结果刷新列表。
}

/** 按 id 取一份。 */
export function findResume(data_dir,id,{includeArchived=false}={}){
	return readMine(data_dir).resumes.find((item)=>item.id===id&&!item.deletedAt&&(includeArchived||!item.archivedAt))??null; // 默认只能投递或诊断在用稿件。
}
