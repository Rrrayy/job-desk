/**
 * core/zip.mjs —— 零依赖读写 zip。
 *
 * 两个地方要用它：
 * · docx（Word 文件本质是 zip）
 * · 数据包导出（把 data/ 打包成一个文件带走）
 *
 * Node 自带 zlib，所以只需要手写容器格式。支持 deflate 与 store 两种方式，
 * 读的时候走中央目录（比顺着本地头扫更可靠）。
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * { name: Buffer|string } → zip Buffer
 *
 * @param {{ store?: boolean }} [opts] store=true 时不压缩（已经压过的文件没必要再压）
 */
export function writeZip(entries, { store = false } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const compressed = store ? data : deflateRawSync(data);
    const method = store ? 0 : 8;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // 文件名用 UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuf, end]);
}

/** zip Buffer → { name: Buffer } */
export function readZip(buffer,{maxBytes=Infinity}={}) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66000; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('不是有效的 zip');

  const count = buffer.readUInt16LE(eocd + 10);
  let pointer = buffer.readUInt32LE(eocd + 16);
	const out=Object.create(null); // ZIP 文件名不应触发对象原型 setter。
	let expanded=0; // 统计实际解压结果。

  for (let i = 0; i < count; i += 1) {
		if(pointer<0||pointer+46>buffer.length) throw new Error('zip 中央目录损坏'); // 目录字段必须完整可读。
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) throw new Error('zip 中央目录损坏');
    const method = buffer.readUInt16LE(pointer + 10);
		if(method!==0&&method!==8) throw new Error(`zip 压缩方式不支持：${method}`); // 只处理明确支持的 store 与 deflate。
		const expected_crc=buffer.readUInt32LE(pointer+16); // 中央目录记录原文件 CRC。
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const nameLen = buffer.readUInt16LE(pointer + 28);
    const extraLen = buffer.readUInt16LE(pointer + 30);
    const commentLen = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLen).toString('utf8');

		if(pointer+46+nameLen+extraLen+commentLen>buffer.length) throw new Error('zip 中央目录损坏'); // 文件名、扩展和注释不能越界。
		if(Object.hasOwn(out,name)) throw new Error(`zip 中有重复文件：${name}`); // 拒绝同名条目被后者静默覆盖。
		if(localOffset<0||localOffset+30>buffer.length) throw new Error('zip 本地文件头损坏'); // 本地文件头必须完整。
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
		if(localOffset+30+localNameLen+localExtraLen+compressedSize>buffer.length) throw new Error('zip 文件内容不完整'); // 声明的数据范围必须落在文件内。
		const localName=buffer.subarray(localOffset+30,localOffset+30+localNameLen).toString('utf8'); // 核对本地头和中央目录的文件名。
		if(localName!==name) throw new Error('zip 本地文件名与中央目录不一致'); // 避免两个目录对同一内容给出不同路径。
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
	const remaining=maxBytes-expanded; // 每个条目共用同一份解压额度。
	const content=method===0?Buffer.from(raw):inflateRawSync(raw,Number.isFinite(remaining)?{maxOutputLength:Math.max(1,remaining)}:undefined); // 解压时即执行限制。
	expanded+=content.length; // 使用实际大小，兼容不同压缩比。
	if(expanded>maxBytes) throw Object.assign(new Error('数据包解压后超过大小限制'),{code:'ERR_BUFFER_TOO_LARGE'}); // 空条目可以正好处于上限。
	if(crc32(content)!==expected_crc) throw new Error(`zip 文件校验失败：${name}`); // 内容与归档声明不符时拒绝导入。
	out[name]=content; // 保存本条解压结果。

    pointer += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
