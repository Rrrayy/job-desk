import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { atomicSwap } from '../scripts/atomic-swap.mjs';

/**
 * 原子替换目录。
 *
 * 这条逻辑存在的唯一理由：在「应用可能正在运行」时重新打包。
 * 踩过一次真实的坑 —— 替换失败后代码把完好的旧目录删了，
 * 结果用户手里只剩残缺目录，桌面快捷方式双击没反应。
 */

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'jobdesk-swap-'));
  const target = join(root, 'portable');
  const staging = join(root, 'portable.tmp');
  const backup = join(root, 'portable.bak');
  return { root, target, staging, backup, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const write = (dir, name, content) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), content, 'utf8');
};

test('正常替换：新内容生效，备份被清掉', () => {
  const { target, staging, backup, cleanup } = fixture();
  try {
    write(target, 'version.txt', 'old');
    write(staging, 'version.txt', 'new');

    const result = atomicSwap(staging, target, backup);

    assert.equal(result.ok, true);
    assert.equal(readFileSync(join(target, 'version.txt'), 'utf8'), 'new');
    assert.equal(existsSync(staging), false, '暂存目录应被移走');
    assert.equal(existsSync(backup), false, '备份应被清掉');
  } finally {
    cleanup();
  }
});

test('旧版备份清理中途失败时仍保留可用的新版本',()=>{
	const {target,staging,backup,cleanup}=fixture(); // 隔离正式目录与两个临时位置。
	try{
		write(target,'version.txt','old'); // 模拟正在使用的旧版。
		write(staging,'version.txt','new'); // 模拟已通过冒烟的新版本。
		const result=atomicSwap(staging,target,backup,{rm:(path,options)=>{
			if(path===backup&&existsSync(backup)){
				rmSync(join(backup,'version.txt')); // 模拟递归删除在失败前已删除部分文件。
				throw Object.assign(new Error('文件仍被占用'),{code:'EPERM'}); // 模拟余下文件无法删除。
			}
			rmSync(path,options); // 其他清理沿用真实文件系统。
		}});
		assert.deepEqual(result,{ok:true,backupRetained:true}); // 新版本已经成功切换。
		assert.equal(readFileSync(join(target,'version.txt'),'utf8'),'new'); // 正式目录仍保有新版。
	}finally{
		cleanup(); // 清理测试目录。
	}
});

test('暂存目录不存在：直接失败，正式目录一动不动', () => {
  const { target, staging, backup, cleanup } = fixture();
  try {
    write(target, 'version.txt', 'old');

    const result = atomicSwap(staging, target, backup);

    assert.equal(result.ok, false);
    assert.equal(result.moved, false);
    assert.equal(readFileSync(join(target, 'version.txt'), 'utf8'), 'old', '旧版本必须还在');
  } finally {
    cleanup();
  }
});

test('旧目录挪走后替换失败：要把旧版本恢复回去（最关键的一条）', () => {
  const { target, staging, backup, cleanup } = fixture();
  try {
    write(target, 'version.txt', 'old');
    write(staging, 'version.txt', 'new');

    // 真实 Windows 上难稳定复现「挪走后失败」（把文件重命名成目录名居然会成功），
    // 所以注入一个「第二次 rename 就抛错」的实现，精确走到恢复分支。
    let renames = 0;
    const deps = {
      rename: (from, to) => {
        renames += 1;
        if (renames === 2) throw Object.assign(new Error('EPERM: 被占用'), { code: 'EPERM' });
        renameSync(from, to);
      },
    };

    const result = atomicSwap(staging, target, backup, deps);

    assert.equal(result.ok, false);
    assert.equal(result.moved, true);
    assert.match(String(result.error?.code), /EPERM/);
    // 旧版本必须完好无损
    assert.equal(readFileSync(join(target, 'version.txt'), 'utf8'), 'old');
    assert.equal(existsSync(staging), true, '新版本还留在暂存目录里，下次可以直接重试');
  } finally {
    cleanup();
  }
});

test('上一次失败留下的备份不会被误当成旧版本', () => {
  const { target, staging, backup, cleanup } = fixture();
  try {
    write(target, 'version.txt', 'current');
    write(staging, 'version.txt', 'new');
    write(backup, 'version.txt', 'stale-from-old-run');

    const result = atomicSwap(staging, target, backup);

    assert.equal(result.ok, true);
    assert.equal(readFileSync(join(target, 'version.txt'), 'utf8'), 'new');
    assert.equal(existsSync(backup), false);
  } finally {
    cleanup();
  }
});

test('正式目录原本不存在时也能装上去（首次打包）', () => {
  const { target, staging, backup, cleanup } = fixture();
  try {
    write(staging, 'version.txt', 'first');

    const result = atomicSwap(staging, target, backup);

    assert.equal(result.ok, true);
    assert.equal(readFileSync(join(target, 'version.txt'), 'utf8'), 'first');
  } finally {
    cleanup();
  }
});
