/**
 * core/pdf-print.mjs —— 用本机浏览器把 HTML 打成 PDF。
 *
 * 为什么不自己生成 PDF：中文 PDF 需要嵌入字体子集，手写生成器要么体积爆炸、
 * 要么排版远不如浏览器。而用户机器上**几乎一定有** Edge 或 Chrome，
 * 无头打印一次只要 2 秒（实测 28KB / A4 单页 / 中文正常）。
 *
 * 代价：这是本功能唯一的外部依赖（浏览器），没有浏览器时必须明确报错，
 * 不能让用户以为「导出中…」然后拿到一个空文件。
 */

import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run_browser=promisify(execFile); // 等待浏览器打印时允许服务继续处理其他请求。

/** 常见浏览器路径（Windows 优先，其它平台按命令名找）。 */
const CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

/** 找可用的浏览器；找不到返回 null。 */
export function findBrowser() {
  for (const path of CANDIDATES) {
    if (existsSync(path)) return path;
  }
  // 非 Windows：退化成命令名，让系统去 PATH 里找
  if (process.platform !== 'win32') {
    for (const name of ['google-chrome', 'chromium', 'microsoft-edge']) {
      try {
        const found = execFileSync('which', [name], { encoding: 'utf8' }).trim();
        if (found) return found;
      } catch {
        /* 换下一个 */
      }
    }
  }
  return null;
}

/**
 * HTML → PDF。
 *
 * @param {string} html 完整 HTML 文档
 * @param {{ browser?: string, timeoutMs?: number }} [opts]
 * @returns {Buffer}
 */
export async function htmlToPdf(html, { browser = null, timeoutMs = 30000, signal } = {}) {
  const exe = browser ?? findBrowser();
  if (!exe) {
    throw new Error(
      '导出 PDF 需要本机有 Edge 或 Chrome（用浏览器的打印引擎），没找到。请改用「导出 Word」或用浏览器打开 HTML 打印。',
    );
  }

	const dir=await mkdtemp(join(tmpdir(),'jobdesk-pdf-')); // 每个任务独立保存临时文件。
  const htmlPath = join(dir, 'resume.html');
  const pdfPath = join(dir, 'resume.pdf');

  try {
		await writeFile(htmlPath,html,'utf8'); // 写入同源的排版文档。
		const url=pathToFileURL(htmlPath).href; // 正确编码本机路径。

    try {
		await run_browser(
        exe,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-pdf-header-footer',
          `--user-data-dir=${join(dir, 'profile')}`,
          `--print-to-pdf=${pdfPath}`,
          '--virtual-time-budget=5000',
          url,
        ],
        // stderr 必须接住：`stdio: 'ignore'` 时浏览器失败只剩一句「Command failed」，
        // 真实原因（退出码 / 被谁杀的 / profile 建不起来）全丢 —— 这个 flake 就是被这个坑住的。
			{timeout:timeoutMs,windowsHide:true,signal}, // 响应超时及客户端取消。
      );
    } catch (error) {
      const detail = String(error?.stderr ?? '')
        .trim()
        .split('\n')
        .filter(Boolean)
        .slice(-3)
        .join(' ')
        .slice(0, 300);
      const reason = error?.signal
        ? `被信号 ${error.signal} 终止（可能超时或被杀进程）`
        : `退出码 ${error?.status ?? '未知'}`;
      throw new Error(`浏览器打印失败（${reason}）${detail ? `：${detail}` : ''}`);
    }

		const buffer=await readFile(pdfPath).catch(()=>{throw new Error('浏览器没有产出 PDF（可能是页面加载失败）');}); // 读取完整的打印产物。
    if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new Error('浏览器产出的不是有效 PDF');
    }
    return buffer;
  } finally {
    // 临时目录里有浏览器 profile（几十 MB），必须清掉
    try {
		await rm(dir,{recursive:true,force:true,maxRetries:2,retryDelay:100}); // 释放浏览器临时目录。
    } catch {
      /* Windows 上可能还被占用，留着也无妨：在系统临时目录里 */
    }
  }
}
