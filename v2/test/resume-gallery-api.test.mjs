import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startServer } from '../server.mjs';
import { recommendRoleTemplate } from '../core/resume-role-templates.mjs'; // 检查岗位推荐的边界。
import { MAX_RESUMES } from '../core/resume-store.mjs';
import { RESUME_DIRECTIONS } from '../core/resume-templates.mjs';
import { RESUME_LAYOUTS } from '../core/resume-layouts.mjs';

/**
 * 模板库的三个端点：gallery / thumb / apply。
 *
 * 这里最该守住的两件事：
 *   ① 两个 GET **零写盘** —— 「读一次写一次」的端点会让备份、协作、diff 全部失真；
 *   ② 套用只有一条写路径（`addResume`），所以 409 上限行为天然一致。
 */

const PROFILE = {
  name: '示例同学',
  skills: ['C++17/20', 'Linux', 'epoll', 'Java', 'JVM', 'Spring Boot', 'Go', 'Kubernetes', 'Python', 'LLM', 'RAG'],
  projects: [
    { name: '轻量 RPC 框架', stack: ['C++'], bullets: ['基于 epoll 的事件循环，处理 TCP 粘包', '实现服务发现与一致性哈希'] },
    { name: '订单交易服务', stack: ['Java', 'Spring Boot'], bullets: ['JVM 调优把 Full GC 从 1.2s 降到 180ms'] },
  ],
  contact: { email: 'a@example.com', phone: '13800138000', school: '示例大学', graduation: '2028-06' },
};

/** 起一个临时目录的 server；`profile` 决定有没有画像。 */
async function withServer(run, { profile = null, resumes = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-gallery-'));
  mkdirSync(join(dir, 'leads'), { recursive: true });
  writeFileSync(join(dir, 'leads', 'latest.json'), JSON.stringify({ generatedAt: '2026-12-04T00:00:00.000Z', sources: [], total: 0, leads: [] }), 'utf8');
  if (profile) writeFileSync(join(dir, 'profile.json'), JSON.stringify(profile), 'utf8');
  if (resumes) {
    mkdirSync(join(dir, 'resumes'), { recursive: true });
    const list = Array.from({ length: resumes }, (_, index) => ({
      id: `r_seed${index}`,
      title: `旧版 ${index}`,
      markdown: `# 旧版 ${index}`,
      source: 'manual',
      importedFrom: '',
      layout: 'clean',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: `2026-12-0${(index % 9) + 1}T00:00:00.000Z`,
    }));
    writeFileSync(join(dir, 'resumes', 'mine.json'), JSON.stringify({ version: 1, resumes: list }), 'utf8');
  }

  const originalLog = console.log;
  console.log = () => {};
  const { server, address } = await startServer({ port: 0, logFile: join(dir, 'events.jsonl'), dataDir: dir });
  try {
    return await run({ base: address, dir });
  } finally {
    console.log = originalLog;
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

const post = (base, path, body) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** 目录快照：文件名 + 字节数 + mtime。用来钉住「GET 不许写盘」。 */
function snapshotDir(dir) {
  const out = [];
  const walk = (current, prefix) => {
    for (const name of readdirSync(current).sort()) {
      const full = join(current, name);
      const stat = statSync(full);
      const rel = prefix ? `${prefix}/${name}` : name;
      if (stat.isDirectory()) walk(full, rel);
      else out.push(`${rel}:${stat.size}:${stat.mtimeMs}`);
    }
  };
  walk(dir, '');
  return out.join('\n');
}

test('模板库：GET gallery 返回 12 张卡 + 12 张缩略图 + 4 个版式', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/resume/gallery`);
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.equal(data.view, 'direction');
    assert.equal(data.count, 12);
    assert.equal(data.directions.length, 12);
    assert.equal(data.layouts.length, RESUME_LAYOUTS.length);
    assert.equal(Object.keys(data.thumbs).length, 12);

    // 卡上要能回答「这张卡投什么岗、筛什么、有哪些版式」
    for (const card of data.directions) {
      assert.ok(card.id && card.label && card.target, `卡片字段不全：${JSON.stringify(card).slice(0, 80)}`);
      assert.ok(card.probe, `${card.id} 缺少「它筛什么」`);
      assert.equal(card.layouts.length, RESUME_LAYOUTS.length);
      assert.equal(card.layout, card.defaultLayout, '单卡模式默认用自己的 defaultLayout');
    }

    // 缩略图必须带可注入的 html（<style> + body 片段）
    for (const thumb of Object.values(data.thumbs)) {
      assert.match(thumb.html, /<style>/, '缩略图要带 CSS');
      assert.match(thumb.html, /@page/, '缩略图 CSS 要含 A4 @page');
      assert.ok(thumb.chars > 0 && thumb.headings.length > 0);
    }

    // 没画像时 readiness 为空、profileReady=false，但卡照常出（模板库不依赖模型/画像）
    assert.equal(data.profileReady, false);
    assert.equal(data.directions[0].readiness, null);
  });
});

test('模板库：有画像时卡片带 readiness（素材少的方向要提示，不伪造内容）', async () => {
  await withServer(
    async ({ base }) => {
      const data = await (await fetch(`${base}/api/resume/gallery`)).json();
      assert.equal(data.profileReady, true);

      const backend = data.directions.find((card) => card.id === 'backend');
      assert.ok(backend.readiness.hits > 0, '后端方向应该命中关键词');
      assert.equal(backend.readiness.ready, true);
      assert.equal(backend.readiness.notice, '', '有料就不该报警');

      const security = data.directions.find((card) => card.id === 'security');
      assert.equal(security.readiness.ready, false);
      assert.match(security.readiness.notice, /素材较少/, '没料要明说，但不拦着套用');
    },
    { profile: PROFILE },
  );
});

test('模板库：?view=matrix 出 48 张卡，且默认不一次性下发 html', async () => {
  await withServer(async ({ base }) => {
    const data = await (await fetch(`${base}/api/resume/gallery?view=matrix`)).json();
    assert.equal(data.view, 'matrix');
    assert.equal(data.count, 12 * RESUME_LAYOUTS.length);
    assert.equal(data.count, 48);

    const ids = new Set(data.directions.map((card) => card.id));
    assert.equal(ids.size, 48, '矩阵模式的 id 必须唯一（direction.layout）');
    assert.ok(ids.has('cpp.clean') && ids.has('cpp.sidebar'));

    assert.equal(Object.keys(data.thumbs).length, 48);
    assert.ok(Object.values(data.thumbs).every((thumb) => thumb.html === ''), '48 × 9KB 不该一次下发');
    assert.ok(Object.values(data.thumbs).every((thumb) => thumb.lazy === true), '要给 lazy 标记让前端逐张拉');
  });
});

test('模板库：?thumbs=0 不带缩略图（测试与低带宽用）', async () => {
  await withServer(async ({ base }) => {
    const data = await (await fetch(`${base}/api/resume/gallery?thumbs=0`)).json();
    assert.equal(data.count, 12);
    assert.deepEqual(data.thumbs, {});
  });
});

test('模板库：?layout=sidebar 让 12 张卡统一换壳', async () => {
  await withServer(async ({ base }) => {
    const data = await (await fetch(`${base}/api/resume/gallery?layout=sidebar`)).json();
    for (const card of data.directions) {
      assert.equal(card.layout, 'sidebar');
      assert.equal(data.thumbs[card.id].layout, 'sidebar');
    }
  });
});

test('缩略图：GET thumb 返回与真实导出同源的 html', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/resume/thumb?direction=cpp&layout=clean`);
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.equal(data.direction, 'cpp');
    assert.equal(data.layout, 'clean');
    assert.equal(data.mode, 'sample');
    assert.match(data.html, /^<style>/);
    assert.match(data.html, /@page/);
    assert.match(data.html, /class="resume/);
    assert.equal(data.fallback, false);
    assert.ok(data.meta.estimatePages >= 1);
    assert.ok(data.meta.headings.includes('求职意向'), `实际标题：${data.meta.headings.join('/')}`);

    // 换版式同一个内容源：sidebar 必须出现 <aside class="side">
    const sidebar = await (await fetch(`${base}/api/resume/thumb?direction=cpp&layout=sidebar`)).json();
    assert.match(sidebar.html, /<aside class="side">/);
    assert.match(sidebar.html, /width: 64mm/);
  });
});

test('缩略图：未知方向 400，版式非法回落 clean 且带 fallback', async () => {
  await withServer(async ({ base }) => {
    const unknown = await fetch(`${base}/api/resume/thumb?direction=不存在`);
    assert.equal(unknown.status, 400);
    assert.match((await unknown.json()).error, /未知方向/);

    const missing = await fetch(`${base}/api/resume/thumb`);
    assert.equal(missing.status, 400, '不传方向也是 400，不是 500');

    const badLayout = await fetch(`${base}/api/resume/thumb?direction=cpp&layout=乱写的版式`);
    assert.equal(badLayout.status, 200, '版式非法不报 404，回落即可');
    const body = await badLayout.json();
    assert.equal(body.layout, 'clean');
    assert.equal(body.fallback, true);
    assert.ok(body.warnings.some((text) => /不认识/.test(text)));

    // 老 key 是正常映射，不该标成「不认识」
    const legacy = await (await fetch(`${base}/api/resume/thumb?direction=cpp&layout=showcase`)).json();
    assert.equal(legacy.layout, 'sidebar');
    assert.equal(legacy.fallback, false);
  });
});

test('缩略图：mode=profile 没有画像时 400，不悄悄回退到示例', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/resume/thumb?direction=cpp&mode=profile`);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /还没有画像/);
  });
  await withServer(
    async ({ base }) => {
      const res = await fetch(`${base}/api/resume/thumb?direction=cpp&mode=profile`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.mode, 'profile');
      assert.match(data.html, /示例同学/, 'profile 模式要用用户的画像');
      assert.doesNotMatch(data.html, /样例同学/, '不能悄悄换成示例画像');
    },
    { profile: PROFILE },
  );
});

test('两个 GET 端点零写盘（调用前后目录快照一致）', async () => {
  await withServer(
    async ({ base, dir }) => {
      const before = snapshotDir(dir);
      assert.equal((await fetch(`${base}/api/resume/gallery`)).status, 200);
      assert.equal((await fetch(`${base}/api/resume/gallery?view=matrix&thumbs=0`)).status, 200);
      assert.equal((await fetch(`${base}/api/resume/thumb?direction=cpp&layout=modern`)).status, 200);
      assert.equal((await fetch(`${base}/api/resume/thumb?direction=cpp&mode=profile`)).status, 200);
      const after = snapshotDir(dir);
      assert.equal(after, before, 'gallery / thumb 不许落盘（包括 mtime 变化）');
    },
    { profile: PROFILE, resumes: 1 },
  );
});

test('岗位模板目录公开，十二份范例与套用后的模块顺序一致',async()=>{
	await withServer(async({base})=>{
		const {templates}=await (await fetch(base+'/api/resume/workbench/templates')).json(); // 读取公开卡片。
		assert.equal(templates.length,12); // 现有技术方向全部可见。
		const projects=new Set(); // 确认每个岗位都有自己的范例项目。
		for(const template of templates){
			const sample=await (await fetch(base+'/api/resume/workbench/paper?layout=clean&direction='+template.id)).text(); // 固定外观比较内容差异。
			const headings=[...sample.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((match)=>match[1]); // 提取完整范例的模块。
			assert.deepEqual(headings,template.sections); // 卡片说明和纸面一致。
			projects.add(sample.match(/<h3>([^<]+)<\/h3>/g).find((title)=>!/示例大学|示例科技/.test(title))); // 取范例专属项目名。
			const response=await post(base,'/api/resume/apply',{direction:template.id}); // 从同一模板创建实际草稿。
			assert.equal(response.status,200); // 无画像也可套用每个方向。
			const {resume}=await response.json(); // 读取真实存储结果。
			assert.equal(resume.document.direction,template.id); // 保留岗位元数据。
			assert.equal(resume.markdown,''); // 新草稿无范例文字。
			assert.deepEqual(resume.document.sections.map(({title})=>title),headings); // 保留岗位章节结构。
			assert.ok(resume.document.sections.every((section)=>section.hint&&!section.items.length&&!section.note)); // 提示独立于空白正文。
		}
		assert.equal(projects.size,12); // 十二个不同项目。
		assert.equal((await fetch(base+'/api/resume/workbench/paper?direction=invalid')).status,404); // 未知岗位明确失败。
	});
});

test('显式使用示例创建可编辑稿，空白套用仍不带范例正文',async()=>{
	await withServer(async({base})=>{
		const example=await post(base,'/api/resume/apply',{direction:'java',includeSample:true}); // 确认套用范例内容。
		assert.equal(example.status,200); // 使用范例无需求职档案。
		const {resume}=await example.json(); // 验证实际创建的文件。
		assert.equal(resume.document.sampleDraft,true); // 编辑器可辨认示例来源。
		assert.match(resume.markdown,/订单库存服务/); // 范例项目是可编辑的正文。
		assert.match(resume.title,/示例简历/); // 列表可区别虚构稿件。
		const blank=await (await post(base,'/api/resume/apply',{direction:'java',includeSample:false})).json(); // 用相同模板从空白开始。
		assert.equal(blank.resume.markdown,''); // 不带入范例身份或经历。
		assert.equal(blank.resume.document.sampleDraft,undefined); // 空白稿无需虚构提示。
		const removed=await post(base,'/api/resume/mine/delete',{id:resume.id}); // 删除示例稿验证结果。
		assert.equal(removed.status,200); // 可以移除已创建的示例稿。
		const list=await (await fetch(base+'/api/resume/mine')).json(); // 重新查询列表。
		assert.deepEqual(list.resumes.map(({id})=>id),[blank.resume.id]); // 只删除确认的稿件。
	});
});

test('岗位推荐区分明确方向与歧义岗位',()=>{
	assert.equal(recommendRoleTemplate('C++ 后端开发','backend'),'cpp'); // 明确的 C++ 岗位。
	assert.equal(recommendRoleTemplate('Go 语言开发实习','backend'),'go'); // 本地化名称可细分。
	assert.equal(recommendRoleTemplate('AI Agent 应用开发','llm'),'agent'); // 在大模型方向内识别 Agent。
	assert.equal(recommendRoleTemplate('Java / Go 开发','backend'),null); // 多语言需求由用户选择。
	assert.equal(recommendRoleTemplate('产品经理','product'),null); // 首期目录外的岗位不强配。
});

test('档案填充按岗位优先排列真实项目，保留低相关项目',async()=>{
	const profile={name:'档案示例',contact:{email:'demo@example.com'},skills:['SQL'],projects:[{name:'界面练习',stack:['CSS']},{name:'C++ 队列',stack:['C++','epoll'],bullets:['用固定工作负载测试吞吐']} ]}; // 模拟两个相关度不同的项目。
	await withServer(async({base})=>{
		const response=await fetch(base+'/api/resume/workbench/profile?direction=cpp'); // 只有用户主动填充才调用。
		assert.equal(response.status,200); // 档案可用于确认。
		const {sections}=await response.json(); // 读取未写入草稿的项目。
		assert.deepEqual(sections.find((section)=>section.kind==='projects').items.map(({title})=>title),['C++ 队列','界面练习']); // 只重新排序，保留项目。
	},{profile});
});

test('套用只存空白文档，有画像时也不自动带入个人信息', async () => {
  await withServer(
    async ({ base }) => {
      const res = await post(base, '/api/resume/apply', { direction: 'cpp', layout: 'modern' });
      assert.equal(res.status, 200, await res.clone().text());
      const data = await res.json();

      assert.ok(data.resume.id, '要真的存了一份');
      assert.equal(data.resume.layout, 'modern');
      assert.equal(data.resume.source, 'template');
      assert.equal(data.used, 1);
      assert.equal(data.limit, MAX_RESUMES);
	  assert.equal(data.resume.markdown,''); // 正文完全空白。
	  assert.equal(data.resume.document.personal.name,''); // 真实姓名没有进草稿。
	  assert.ok(data.resume.document.sections.every((section)=>section.items.length===0)); // 项目等经历也没有带入。
      assert.deepEqual(data.warnings, []);

      const list = await (await fetch(`${base}/api/resume/mine`)).json();
      assert.equal(list.used, 1);
    },
    { profile: PROFILE },
  );
});

test('模板预览只使用虚构示例，填充接口单独返回真实资料', async () => {
  await withServer(
    async ({ base }) => {
	  const preview=await (await fetch(base+'/api/resume/workbench/paper?layout=modern&preset=project')).text(); // 读取模板纸面。
	  assert.match(preview,/样例同学/); // 成品缩略图使用虚构身份。
	  assert.doesNotMatch(preview,/私有项目标记/); // 公开模板纸面不含真实资料。
	  const profile=await (await fetch(base+'/api/resume/workbench/profile')).json(); // 用户打开显式填充入口。
	  assert.equal(profile.personal.name,'档案所有人'); // 确认仅填充读取真实档案。
	  assert.equal(profile.sections[1].items[0].title,'私有项目标记'); // 项目可通过表单审核。
    },
    {
	  profile:{name:'档案所有人',skills:['C++'],projects:[{name:'私有项目标记',stack:['C++'],bullets:['实现服务发现与接口封装']}]},
    },
  );
});

test(`套用：连存到上限后第 ${MAX_RESUMES + 1} 次 409，并指出该删哪份`, async () => {
  await withServer(
    async ({ base }) => {
      for (let index = 1; index <= MAX_RESUMES; index += 1) {
        const res = await post(base, '/api/resume/apply', { direction: 'backend', title: `第 ${index} 份` });
        assert.equal(res.status, 200, `第 ${index} 次应该成功`);
      }
      const over = await post(base, '/api/resume/apply', { direction: 'backend' });
      assert.equal(over.status, 409);
      const body = await over.json();
      assert.match(body.error, new RegExp(`最多只能存 ${MAX_RESUMES} 份`));
      assert.equal(body.limit, MAX_RESUMES);
      assert.ok(body.oldest?.id, '要指出最久没改的那份，界面才能定位到它');
    },
    { profile: PROFILE },
  );
});

test('没有画像也能选项目优先版，拒绝不存在的方向和版式', async () => {
  await withServer(async ({ base }) => {
	const no_profile=await post(base,'/api/resume/apply',{layout:'modern',preset:'project'}); // 全新安装可以直接创建简历。
	assert.equal(no_profile.status,200); // 画像变为可选的资料来源。
	assert.equal((await no_profile.json()).resume.document.sections[0].title,'项目经历'); // 项目优先从模块顺序体现。
  });

  await withServer(
    async ({ base }) => {
      const unknown = await post(base, '/api/resume/apply', { direction: '不存在的方向' });
      assert.equal(unknown.status, 400);
	  assert.match((await unknown.json()).error,/找不到这个简历方向/); // 给旧入口明确反馈。

	  const invalid=await post(base,'/api/resume/apply',{direction:'cpp',layout:'乱写的版式'}); // 无效版式不能创建档案。
	  assert.equal(invalid.status,400); // 留在模板页并展示错误。
    },
    { profile: PROFILE },
  );
});

test('模板草稿端点行为不变（既有 GET 的写副作用仍在，本次不动）', async () => {
  await withServer(
    async ({ base }) => {
      const data = await (await fetch(`${base}/api/resume/templates`)).json();
      assert.equal(data.profileReady, true);
      assert.equal(data.templates.length, RESUME_DIRECTIONS.length, '方向从 6 扩到 12，模板也应该是 12 份');
      assert.ok(data.templates.every((item) => item.markdown.includes('示例同学')));
    },
    { profile: PROFILE },
  );

  await withServer(async ({ base }) => {
    const data = await (await fetch(`${base}/api/resume/templates`)).json();
    assert.equal(data.profileReady, false);
    assert.deepEqual(data.templates, []);
  });
});
