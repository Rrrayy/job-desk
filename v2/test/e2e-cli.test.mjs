import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'bin', 'jobdesk.mjs');

/**
 * 端到端：真的起一个 node 子进程跑 CLI。
 *
 * 为什么不用 import：CLI 是给人用的东西，退出码、stdout 文案、「参数错了会不会静默」都在
 * 进程边界上。只测模块内部函数，会漏掉最大的一类问题——命令跑通了但什么都没说。
 */
function run(args, env = {}) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', ...env },
    timeout: 60000,
  });
  return { code: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function tempData() {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-e2e-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('e2e：init → add → move → 非法迁移 → list', () => {
  const { dir, cleanup } = tempData();
  try {
    assert.equal(run(['init'], { JOBDESK_DATA: dir }).code, 0);

    const added = run(['add', '--company', '示例甲', '--title', '后端开发实习生', '--city', '南京'], { JOBDESK_DATA: dir });
    assert.equal(added.code, 0);
    assert.match(added.out, /已记入收件箱/);
    const id = /id = (\S+)/.exec(added.out)?.[1];
    assert.ok(id, `输出里应有 id：${added.out}`);

    const moved = run(['move', id, 'applied'], { JOBDESK_DATA: dir });
    assert.equal(moved.code, 0);
    assert.match(moved.out, /已标记投递/);

    // 非法迁移必须退出码非 0 并说清可去哪
    const illegal = run(['move', id, 'inbox'], { JOBDESK_DATA: dir });
    assert.equal(illegal.code, 1);
    assert.match(illegal.out, /不允许/);
    assert.match(illegal.out, /可去/);

    const list = run(['list'], { JOBDESK_DATA: dir });
    assert.match(list.out, /示例甲/);
    assert.match(list.out, /已投/);
  } finally {
    cleanup();
  }
});

test('e2e：CLI 可按细分招聘阶段推进，并保留面试轮数', () => {
	const { dir, cleanup } = tempData();
	try {
		const added = run(['add', '--company', '阶段公司', '--title', '工程师'], { JOBDESK_DATA: dir });
		const id = /id = (\S+)/.exec(added.out)?.[1];
		assert.ok(id);
		assert.equal(run(['move', id, 'applied'], { JOBDESK_DATA: dir }).code, 0);
		assert.equal(run(['move', id, 'ai_interview'], { JOBDESK_DATA: dir }).code, 0);
		assert.equal(run(['move', id, 'interview_2'], { JOBDESK_DATA: dir }).code, 0);
		assert.equal(run(['move', id, 'hr_interview'], { JOBDESK_DATA: dir }).code, 0);
		const listed = run(['list'], { JOBDESK_DATA: dir });
		assert.match(listed.out, /HR 面/);
	} finally {
		cleanup();
	}
});

test('e2e：CLI 归档记录可恢复到原阶段', () => {
	const { dir, cleanup } = tempData();
	try {
		const added = run(['add', '--company', '恢复公司', '--title', '工程师'], { JOBDESK_DATA: dir });
		const id = /id = (\S+)/.exec(added.out)?.[1];
		assert.ok(id);
		assert.equal(run(['move', id, 'applied'], { JOBDESK_DATA: dir }).code, 0);
		assert.equal(run(['move', id, 'offer'], { JOBDESK_DATA: dir }).code, 0);
		assert.equal(run(['move', id, 'archived'], { JOBDESK_DATA: dir }).code, 0);
		const blocked = run(['move', id, 'applied'], { JOBDESK_DATA: dir });
		assert.equal(blocked.code, 1);
		assert.match(blocked.out, /可去：Offer/);
		assert.equal(run(['move', id, 'offer'], { JOBDESK_DATA: dir }).code, 0);
		assert.match(run(['list'], { JOBDESK_DATA: dir }).out, /Offer/);
	} finally {
		cleanup();
	}
});

test('e2e：缺参数时退出码非 0，且给出用法，不静默成功', () => {
  const { dir, cleanup } = tempData();
  try {
    const noTitle = run(['add', '--company', '只有公司'], { JOBDESK_DATA: dir });
    assert.equal(noTitle.code, 1);
    assert.match(noTitle.out, /需要 --company 与 --title/);

    const noArgs = run(['move'], { JOBDESK_DATA: dir });
    assert.equal(noArgs.code, 1);
    assert.match(noArgs.out, /用法/);

    const unknown = run(['不存在的命令'], { JOBDESK_DATA: dir });
    assert.equal(unknown.code, 1);
  } finally {
    cleanup();
  }
});

test('e2e：apply 从岗位池投出去，投递日期由状态迁移产生', () => {
  const { dir, cleanup } = tempData();
  try {
    const leads = JSON.stringify([{ 公司: '示例乙', 岗位: 'C++ 实习', 城市: '上海', 链接: 'https://example.com/a' }]);
    writeFileSync(join(dir, 'leads.json'), leads, 'utf8');

    const imported = run(['import', join(dir, 'leads.json')], { JOBDESK_DATA: dir });
    assert.equal(imported.code, 0);
    assert.match(imported.out, /已导入 1 条/);

    const applied = run(['apply', '1'], { JOBDESK_DATA: dir });
    assert.equal(applied.code, 0);
    assert.match(applied.out, /已记为已投/);

    const list = run(['list'], { JOBDESK_DATA: dir });
    assert.match(list.out, /示例乙/);
    assert.match(list.out, /已投/);
    assert.match(list.out, new RegExp(new Date().toISOString().slice(0, 7)), '应有今天的投递日期');
  } finally {
    cleanup();
  }
});

test('e2e：网页已投的岗位再用 CLI apply 不会生成第二条记录',()=>{
	const {dir,cleanup}=tempData();
	try{
		const source=join(dir,'leads.json'); // 使用 CLI 正常导入岗位池。
		writeFileSync(source,JSON.stringify([{公司:'示例网页公司',岗位:'后端实习',城市:'上海',链接:'https://example.com/web-job'}]),'utf8'); // 准备一个唯一岗位。
		assert.equal(run(['import',source],{JOBDESK_DATA:dir}).code,0); // 让网页与 CLI 共用真实岗位键。
		const lead=JSON.parse(readFileSync(join(dir,'leads','latest.json'),'utf8')).leads[0]; // 读取岗位池生成的唯一键。
		const at=new Date().toISOString(); // 用网页接口相同的事件格式模拟已完成的投递。
		const web_events=[
			{at,type:'capture',appId:'web_apply_1',data:{company:lead.company,title:lead.title,city:lead.city,salary:lead.salary,url:lead.url,channel:lead.channel,kind:lead.kind,sourceId:lead.sourceId,leadKey:lead.key}},
			{at,type:'transition',appId:'web_apply_1',from:'inbox',to:'applied'},
		];
		appendFileSync(join(dir,'events.jsonl'),web_events.map((event)=>JSON.stringify(event)+'\n').join(''),'utf8'); // 注入网页已经写入的正式投递事件。
		for(let attempt=0;attempt<2;attempt++){
			const applied=run(['apply','1'],{JOBDESK_DATA:dir}); // 重复执行 CLI 也必须复用该记录。
			assert.equal(applied.code,0,applied.out);
			assert.match(applied.out,/已经记为已投/); // 明确告知已有记录。
			assert.match(applied.out,/web_apply_1/); // 返回网页创建的同一 ID。
		}
		const events=readFileSync(join(dir,'events.jsonl'),'utf8').trim().split(/\r?\n/).map((line)=>JSON.parse(line)); // 检查事件日志没有增长出重复投递。
		assert.equal(events.filter((event)=>event.type==='capture').length,1); // 同一岗位仅一条 capture。
		assert.equal(events.filter((event)=>event.type==='transition'&&event.to==='applied').length,1); // 同一岗位仅一次投递迁移。
	}finally{
		cleanup();
	}
});

test('e2e：check 在干净数据上退出 0，事件文件坏了也能读', () => {
  const { dir, cleanup } = tempData();
  try {
    run(['add', '--company', '甲', '--title', '后端'], { JOBDESK_DATA: dir });
    const clean = run(['check'], { JOBDESK_DATA: dir });
    assert.equal(clean.code, 0);
    assert.match(clean.out, /不变量全部成立/);

    // 追加一行坏数据：应当跳过后继续工作，而不是整库打不开
    const logFile = join(dir, 'events.jsonl');
    writeFileSync(logFile, `${readFileSync(logFile, 'utf8')}{这不是 JSON\n`, 'utf8');
    const after = run(['check'], { JOBDESK_DATA: dir });
    assert.equal(after.code, 0);
    assert.match(after.out, /坏行 1/);
  } finally {
    cleanup();
  }
});

test('e2e：daily 落盘简报，digest 只打印不写文件，export 输出 CSV', () => {
  const { dir, cleanup } = tempData();
  try {
    run(['add', '--company', '示例丙', '--title', '后端'], { JOBDESK_DATA: dir });

    // digest 是「一眼看完今天」，不该产生文件
    const digest = run(['digest'], { JOBDESK_DATA: dir });
    assert.equal(digest.code, 0);
    assert.match(digest.out, /漏斗/);
    assert.equal(existsSync(join(dir, 'digests')), false, 'digest 不该写文件');

    // daily 才是「写进 data/digests/日期.md」的那个
    const daily = run(['daily', '--no-scan'], { JOBDESK_DATA: dir });
    assert.equal(daily.code, 0);
    const day = new Date().toISOString().slice(0, 10);
    const file = join(dir, 'digests', `${day}.md`);
    assert.ok(existsSync(file), `应生成当日简报：${daily.out}`);
    assert.match(readFileSync(file, 'utf8'), /求职简报/);

    const csv = run(['export'], { JOBDESK_DATA: dir });
    assert.equal(csv.code, 0);
    assert.match(csv.out, /公司,岗位,城市,状态/);
  } finally {
    cleanup();
  }
});

test('e2e：backup → 改动 → restore --force 能回到备份时', () => {
  const { dir, cleanup } = tempData();
  try {
    run(['add', '--company', '备份前', '--title', '后端'], { JOBDESK_DATA: dir });
    const backup = run(['backup'], { JOBDESK_DATA: dir });
    assert.equal(backup.code, 0);

    // 不解析 stdout 里的路径：那在 Windows 是 `F:\...`、在 Linux 是 `/home/runner/...`，
    // 用正则抠路径必然有一边失败（CI 上就是这么红的）。直接从约定的目录读。
    const backupsRoot = join(dirname(dir), 'backups');
    const entries = readdirSync(backupsRoot).sort();
    assert.ok(entries.length >= 1, `备份目录里应该有东西：${backupsRoot}`);
    const backupDir = join(backupsRoot, entries[entries.length - 1]);

    run(['add', '--company', '备份后', '--title', '后端'], { JOBDESK_DATA: dir });
    assert.match(run(['list'], { JOBDESK_DATA: dir }).out, /备份后/);

    const restored = run(['restore', backupDir, '--force'], { JOBDESK_DATA: dir });
    assert.equal(restored.code, 0);
    const list = run(['list'], { JOBDESK_DATA: dir }).out;
    assert.match(list, /备份前/);
    assert.doesNotMatch(list, /备份后/, '恢复后不该还有备份之后的记录');
  } finally {
    cleanup();
  }
});

test('e2e：restore 没有备份目录时退出 1，不误删数据', () => {
  const { dir, cleanup } = tempData();
  try {
    run(['add', '--company', '甲', '--title', '后端'], { JOBDESK_DATA: dir });
    const bad = run(['restore', join(dir, '不存在的备份')], { JOBDESK_DATA: dir });
    assert.equal(bad.code, 1);
    assert.match(run(['list'], { JOBDESK_DATA: dir }).out, /甲/, '数据必须还在');
  } finally {
    cleanup();
  }
});

test('e2e：demo 默认写 demo-data，不会污染真实数据目录', () => {
  const { dir, cleanup } = tempData();
  try {
    // 显式给了 JOBDESK_DATA，就写进去（这是测试与 CI 依赖的行为）
    const demo = run(['demo'], { JOBDESK_DATA: dir });
    assert.equal(demo.code, 0);
    assert.ok(existsSync(join(dir, 'events.jsonl')));
		assert.ok(existsSync(join(dir,'leads','jd.json'))); // 演示支持从岗位打开正文。
		assert.ok(existsSync(join(dir,'resumes','mine.json'))); // 演示可直接进入简历工作台。
    assert.match(run(['check'], { JOBDESK_DATA: dir }).out, /不变量全部成立/);
  } finally {
    cleanup();
  }
});
