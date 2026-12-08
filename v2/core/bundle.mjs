/**
 * core/bundle.mjs —— 数据包：把整个 data/ 打成一个文件带走。
 *
 * 为什么需要：工具的核心承诺是「数据只在本机」。那换电脑怎么办？
 * 手动拷 data/ 目录容易漏（尤其是只拷了 events.jsonl 而忘了 leads/）。
 * 所以给一个明确的「导出数据包 / 导入数据包」。
 *
 * ## 默认不打包的东西（这是有意的）
 *
 * · `ai.json` —— 里面是明文 API key。默认排除，要带必须显式 `--with-key`。
 * · `browser-profile/` —— 浏览器登录态，几十 MB，且是敏感的账号凭据。
 * · `*.log` —— 运行日志，没有迁移价值。
 *
 * 数据包里带一个 `manifest.json`，写明格式版本、导出时间、各文件条的校验，
 * 导入时先校验再落盘 —— 半个包导进去比导不进去更糟。
 */

import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

import { readZip, writeZip } from './zip.mjs';

export const BUNDLE_FORMAT = 1;

/** 默认排除的路径（相对 data/ 的目录名或文件后缀）。 */
const EXCLUDE_DIRS = new Set(['browser-profile', '.browser-profile', 'tmp', 'cache']);
const EXCLUDE_SUFFIX = ['.log'];
const KEY_FILE = 'ai.json';

function walk(root, dir = root, out = [], skipped = []) {
  for (const name of readdirSync(dir)) {
    if (EXCLUDE_DIRS.has(name)) continue;
    const full = join(dir, name);
    const stat = lstatSync(full); // 不跟随 data/ 内的链接进入目录树之外。
    const rel = relative(root, full).split(sep).join('/'); // 统一使用归档路径分隔符。
	if(stat.isSymbolicLink()){
		skipped.push(`符号链接未打包：${rel}`); // 明示跳过，避免静默漏掉链接目标内容。
		continue;
	}
	if (stat.isDirectory()) walk(root, full, out, skipped);
    else out.push({ full, rel, size: stat.size }); // 提前检查文件大小，避免先读取超限大文件。
  }
  return out;
}

/**
 * 打数据包。
 *
 * @param {string} dataDir
 * @param {{ withKey?: boolean, now?: Date }} [opts]
 * @returns {{ buffer: Buffer, manifest: object, skipped: string[] }}
 */
export function createBundle(dataDir, { withKey = false, now = new Date(), maxBytes = Infinity } = {}) {
  if (!existsSync(dataDir)) throw new Error('还没有数据目录 —— 先跑一次 jobdesk init 或 jobdesk scan');

  const skipped = [];
  const files = walk(dataDir,dataDir,[],skipped);
  const entries = {};
  const list = [];
	let total_bytes=0; // 网页导出的归档要符合网页导入的上限。

  for (const file of files) {
    const base = file.rel.split('/').pop();
    if (base === KEY_FILE && !withKey) {
      skipped.push('ai.json（含明文 API key，默认不带；要带请加 --with-key）');
      continue;
    }
    if (EXCLUDE_SUFFIX.some((suffix) => base.endsWith(suffix))) continue;

    if(total_bytes+file.size>maxBytes) throw Object.assign(new Error('数据包解压后超过大小限制'),{code:'ERR_BUFFER_TOO_LARGE'}); // 读取文件前拦截超出网页额度的归档。
    const content = readFileSync(file.full);
	total_bytes+=content.length; // 写入归档前计算实际字节数。
	if(total_bytes>maxBytes) throw Object.assign(new Error('数据包解压后超过大小限制'),{code:'ERR_BUFFER_TOO_LARGE'}); // 避免生成无法导入的网页数据包。
    entries[`data/${file.rel}`] = content;
    list.push({
      path: `data/${file.rel}`,
      bytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex').slice(0, 16),
    });
  }

  if (!list.length) throw new Error('数据目录是空的，没有可打包的内容');

  const manifest = {
    format: BUNDLE_FORMAT,
    app: 'job-desk',
    exportedAt: now.toISOString(),
    fileCount: list.length,
    totalBytes: list.reduce((sum, item) => sum + item.bytes, 0),
    withKey: Boolean(withKey),
    files: list,
  };

  entries['manifest.json'] = `${JSON.stringify(manifest, null, 2)}\n`;
	if(total_bytes+Buffer.byteLength(entries['manifest.json'])>maxBytes) throw Object.assign(new Error('数据包解压后超过大小限制'),{code:'ERR_BUFFER_TOO_LARGE'}); // 导入额度也包含清单。

  // 数据本身已经是压过的（jsonl 文本压缩率不错），这里正常压缩
  return { buffer: writeZip(entries), manifest, skipped };
}

/** 校验一个数据包里有什么，不落盘。 */
export function inspectBundle(buffer,options) {
	const entries=readZip(buffer,options); // 网页导入按实际解压体积校验。
  const manifestRaw = entries['manifest.json'];
  if (!manifestRaw) throw new Error('这不是 job-desk 的数据包（缺少 manifest.json）');

  let manifest;
  try {
    manifest = JSON.parse(manifestRaw.toString('utf8'));
  } catch {
    throw new Error('数据包的 manifest.json 损坏了');
  }

  if (manifest?.format !== BUNDLE_FORMAT) {
    throw new Error(`数据包格式版本不对（包里是 ${manifest?.format}，本工具支持 ${BUNDLE_FORMAT}）`);
  }

	if(!Array.isArray(manifest.files)||!manifest.files.length) throw new Error('数据包清单缺少文件列表'); // 不接受空清单。
	if(manifest.fileCount!==manifest.files.length) throw new Error('数据包文件数量与清单对不上'); // 检查文件数量。
	const listed=new Set(); // 防止同一目标重复出现。
	const portable_paths=new Set(); // Windows 会把大小写及尾随点、空格不同的路径视为同一目标。
	let total_bytes=0; // 按清单统计真实字节。
	const problems=[];
	for(const item of manifest.files){
		const name=item?.path; // 只允许进入数据目录。
		if(typeof name!=='string'||!name.startsWith('data/')){problems.push('文件路径不在 data/ 目录');continue;}
		const segments=name.slice(5).split('/'); // 拒绝绝对路径、盘符与目录回跳。
		if(!segments.length||segments.some((part)=>!part||part==='.'||part==='..'||part.length>255||part.includes('\\')||/[<>:"|?*\x00-\x1f]/.test(part)||/[ .]$/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))){problems.push(`不安全或不兼容的数据路径：${name}`);continue;} // 拒绝回跳、NTFS 特殊名和跨平台无法落盘的名称。
		if(listed.has(name)){problems.push(`清单重复列出文件：${name}`);continue;}
		listed.add(name);
		const portable_key=segments.map((part)=>part.normalize('NFC').replace(/[ .]+$/g,'').toLowerCase()).join('/'); // 统一常见 Windows 文件系统别名。
		if(portable_paths.has(portable_key)){problems.push(`文件路径在目标系统上重名：${name}`);continue;} // 防止导入后文件互相覆盖。
		portable_paths.add(portable_key);
		const content=entries[name]; // 读取已完整解压并通过 ZIP CRC 的条目。
		if(!Buffer.isBuffer(content)){problems.push(`清单里有但包里没有：${name}`);continue;}
		if(!Number.isSafeInteger(item.bytes)||item.bytes<0||content.length!==item.bytes){problems.push(`大小对不上：${name}`);continue;}
		total_bytes+=content.length; // 累加实际字节数。
		if(item.sha256&&(!/^[a-f0-9]{16}$/.test(item.sha256)||createHash('sha256').update(content).digest('hex').slice(0,16)!==item.sha256)) problems.push(`校验不匹配：${name}`); // 验证清单中的内容摘要。
	}
	for(const name of portable_paths){
		const segments=name.split('/'); // 逐级检查父路径，避免文件数增加时平方级比较。
		for(let index=1;index<segments.length;index++){
			const parent=segments.slice(0,index).join('/'); // 文件路径的每一级父目录。
			if(portable_paths.has(parent)){problems.push(`文件路径互相冲突：${parent}`);break;} // 一个文件不能同时作为另一个文件的目录。
		}
	}
	for(const name of Object.keys(entries)){
		if(name!=='manifest.json'&&!listed.has(name)) problems.push(`文件不在数据清单内：${name}`); // 未列入清单的文件绝不导入。
	}
	if(Number.isSafeInteger(manifest.totalBytes)&&manifest.totalBytes!==total_bytes) problems.push('数据总大小与清单对不上'); // 总大小也要一致。
  if (problems.length) throw new Error(`数据包不完整：\n  ${problems.slice(0, 5).join('\n  ')}`);

  return { manifest, entries };
}

/**
 * 导入数据包。
 *
 * 先把本机数据复制到同级暂存目录，在暂存副本里导入新数据。
 * 所有文件都写成功后，才以目录重命名一次替换，并把旧文件保留为 .bak。
 *
 * @returns {{ restored: number, backedUp: string[] }}
 */
export function restoreBundle(buffer, dataDir, options) {
	const {manifest,entries}=inspectBundle(buffer,options); // 与导入预检使用一致的额度。
	const target=join(dataDir); // Keep the caller's configured data location.
	const parent=dirname(target); // Stage beside the destination for atomic rename.
	mkdirSync(parent,{recursive:true}); // A first run may not have the parent yet.
	const stage=mkdtempSync(join(parent,'.jobdesk-restore-stage-')); // Build a complete replacement without touching live data.
	const rollback=join(parent,'.jobdesk-restore-backup-'+basename(stage).slice('.jobdesk-restore-stage-'.length)); // Reserve a unique rollback path.
	const existed=existsSync(target); // Preserve user files excluded from the portable bundle.
	let moved_original=false; // Track whether the live directory has moved.
	try{
		rmSync(stage,{recursive:true,force:true}); // cpSync requires a missing destination.
		if(existed) cpSync(target,stage,{recursive:true,errorOnExist:true,force:false}); // Clone all current data before applying the archive.
		else mkdirSync(stage,{recursive:true}); // A new installation starts from an empty staged directory.
		const backedUp=[]; // Return the same .bak records promised by the existing API.
		for(const item of manifest.files){
			const segments=item.path.slice(5).split('/'); // The manifest was fully validated above.
			let directory=stage; // Resolve each parent without following symlinks.
			for(const segment of segments.slice(0,-1)){
				directory=join(directory,segment); // Move down one safe path segment.
				if(existsSync(directory)||(()=>{try{lstatSync(directory);return true;}catch{return false;}})()){
					if(lstatSync(directory).isSymbolicLink()||!lstatSync(directory).isDirectory()) rmSync(directory,{recursive:true,force:true}); // Replace conflicting staged files or links.
				}
				mkdirSync(directory,{recursive:true}); // Create the checked destination parent.
			}
			const file=join(directory,segments.at(-1)); // Final staged destination.
			if(existsSync(file)||(()=>{try{lstatSync(file);return true;}catch{return false;}})()){
				if(lstatSync(file).isSymbolicLink()||!lstatSync(file).isFile()) rmSync(file,{recursive:true,force:true}); // Never follow a pre-existing link.
			}
			if(existsSync(file)){
				const backup_file=file+'.bak'; // Keep the prior contents next to the replaced file.
				rmSync(backup_file,{recursive:true,force:true}); // Match the established replacement semantics.
				writeFileSync(backup_file,readFileSync(file)); // Stage the backup before committing.
				backedUp.push(segments.slice(0,-1).concat(segments.at(-1)+'.bak').join('/')); // Report the backup path relative to dataDir.
			}
			writeFileSync(file,entries[item.path]); // Any failure so far only affects the staged copy.
		}
		if(existed){renameSync(target,rollback);moved_original=true;} // Keep the complete original until the staged copy is ready.
		try{renameSync(stage,target);}catch(error){ // A final rename failure must put the old directory back.
			if(moved_original){renameSync(rollback,target);moved_original=false;} // Restore the original directory atomically.
			throw error; // Return a failure only after rollback.
		}
		if(moved_original){try{rmSync(rollback,{recursive:true,force:true});moved_original=false;}catch{} } // 保留旧目录时，新目录已经完成原子替换。
		return {restored:manifest.files.length,backedUp,manifest}; // Report only committed files.
	}catch(error){
		if(moved_original&&!existsSync(target)){try{renameSync(rollback,target);moved_original=false;}catch(rollback_error){throw new Error(`数据恢复失败，原数据仍保存在 ${rollback}，回滚也失败：${rollback_error.message}`);}} // Protect the original if finalization failed.
		throw error; // Staging failures never mutate the live directory.
	}finally{
		try{rmSync(stage,{recursive:true,force:true});}catch{} // 清理暂存失败不覆盖主要的恢复结果。
	}
}
