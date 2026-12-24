import test from 'node:test';
import assert from 'node:assert/strict';

import { extractPdfText } from '../core/pdf-text.mjs';

test('PDF 文字提取：按文本坐标恢复换行而不是把不同行直接拼接',()=>{
	const cmap='begincmap\n2 beginbfchar\n<01> <0041>\n<02> <0042>\nendbfchar\nendcmap'; // 给合成 PDF 的两个字形提供 Unicode 映射。
	const content='BT /F1 12 Tf 1 0 0 1 20 700 Tm <01> Tj 0 -18 Td <02> Tj ET'; // 两个文字片段位于不同的垂直坐标。
	const objects=[
		'1 0 obj\n<< /Type /Catalog >>\nendobj',
		'2 0 obj\n<< /Type /Font /ToUnicode 3 0 R >>\nendobj',
		`3 0 obj\n<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream\nendobj`,
		`4 0 obj\n<< /Font << /F1 2 0 R >> /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream\nendobj`,
		'5 0 obj\n<< /Type /Page >>\nendobj',
	].join('\n'); // 只构造测试所需的对象与内容流。
	const result=extractPdfText(Buffer.from(`%PDF-1.4\n${objects}\n%%EOF`,'latin1')); // 从 PDF 字节入口执行真实提取逻辑。
	assert.equal(result.text,'A\nB'); // 保留由坐标表达的真实换行。
	assert.equal(result.hasTextLayer,true); // 两个映射后的字形被识别为文字层。
});
