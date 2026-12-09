import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startServer} from '../server.mjs';
import {commitScan,readJdMap} from '../store/leads.mjs';
import {appendEvents} from '../store/log.mjs';
import {PROFILE_TEMPLATE} from '../core/profile.mjs';

async function withInstance(run,options={}){
	const data_dir=await mkdtemp(join(tmpdir(),'jobdesk-32-test-')); // 每个用例独立持久化。
	const {server,address}=await startServer({port:0,logFile:join(data_dir,'events.jsonl'),dataDir:data_dir,...options}); // 使用生产入口启动。
	const call=(route,body)=>fetch(address+route,body===undefined?undefined:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}); // 走真实 HTTP。
	try{await run(call,data_dir);}finally{
		await new Promise((resolve)=>server.close(resolve)); // 释放端口。
		await rm(data_dir,{recursive:true,force:true}); // 清理用例临时数据。
	}
}

test('扫描存储中的 JD 能从详情读取，列表只返回正文可用标记',async()=>{
	await withInstance(async(call,data_dir)=>{
		const jd='岗位职责：负责开发数据服务。任职要求：了解 Node.js 并能编写测试。'; // 完整的虚构岗位要求。
		const key='example:jd-contract'; // 测试用唯一键。
		commitScan(data_dir,[{key,sourceId:'example',company:'示例公司',title:'后端实习',city:'南京',jd}]); // 走真实岗位入库逻辑。
		const list=await (await call('/api/leads')).json(); // 浏览器先取列表。
		assert.equal(list.leads[0].hasJd,true); // 筛选器能辨认已有正文。
		assert.equal(list.leads[0].jd,undefined); // 正文不会把整个列表响应撑大。
		const detail=await (await call('/api/leads/detail?key='+encodeURIComponent(key))).json(); // 详情按需取正文。
		assert.equal(detail.jd,jd); // 跟扫描入库的正文逐字一致。
		assert.equal((await call('/api/leads/detail?key=missing')).status,404); // 已不在池中的岗位给出明确错误。
	});
});

test('最近一次抓取区分部分成功、全部失败和成功但零条',async()=>{
	const key='example:scan-report'; // 使用虚构岗位和来源。
	const complete={id:'complete',label:'完整来源',ok:true,count:0}; // 没岗位时仍算成功。
	const partial={id:'partial',label:'部分来源',ok:true,count:1,partial:true,warning:'部分列表超时'}; // 局部故障可保留旧岗位。
	const failed={id:'failed',label:'故障来源',ok:false,error:'请求超时'}; // 全失败时保留原因。
	const rounds=[
		{leads:[{key,sourceId:'partial',company:'示例公司',title:'后端实习'}],report:[complete,partial,failed]},
		{leads:[],report:[failed]},
		{leads:[],report:[complete]},
	]; // 固定扫描输入，避免外部招聘网站影响结果。
	await withInstance(async(call)=>{
		assert.equal((await call('/api/scan',{})).status,200); // 部分成功仍提交。
		const first=await (await call('/api/leads')).json(); // 模拟刷新后读取报告。
		assert.equal(first.scan.added,1); // 新增和本轮抓到分别落盘。
		assert.equal(first.scan.sources.find((item)=>item.id==='partial').partial,true); // 部分成功保留标记。
		assert.equal((await call('/api/scan',{})).status,502); // 全失败向界面反馈。
		const second=await (await call('/api/leads')).json(); // 失败轮报告仍可回看。
		assert.deepEqual(second.leads,first.leads); // 失败不能清空岗位池。
		assert.equal(second.generatedAt,first.generatedAt); // 岗位池更新时间保持原值。
		assert.equal(second.scan.sources[0].error,'请求超时'); // 最新报告是失败轮。
		assert.equal((await call('/api/scan',{})).status,200); // 后续可正常重试。
		const third=await (await call('/api/leads')).json(); // 已更新到一次正常的零条扫描。
		assert.equal(third.scan.added,0); // 没新增并不代表有异常。
		assert.equal(third.scan.sources[0].ok,true); // 界面可以显示成功。
	},{scanJobs:async()=>rounds.shift()}); // 隔离网络，只替换源适配器入口。
});

test('手工补充职位描述后可筛选，扫描和陈旧页面不能覆盖',async()=>{
	await withInstance(async(call,data_dir)=>{
		const key='example:manual-jd'; // 使用可重复的测试岗位。
		const lead={key,sourceId:'example',company:'示例公司',title:'后端实习'}; // 初始岗位缺少正文。
		const route='/api/leads/jd'; // 使用网页保存入口。
		const jd='岗位职责：开发后端服务。\n任职要求：能编写自动化测试。'; // 保留用户粘贴的段落。
		commitScan(data_dir,[lead]); // 先把无正文岗位保存到池中。
		assert.equal((await call(route,{key,jd:' ',expectedJd:''})).status,400); // 禁止写入空白。
		assert.equal((await call(route,{key:'missing',jd,expectedJd:''})).status,404); // 禁止悬空正文。
		assert.equal((await call(route,{key,jd,expectedJd:''})).status,200); // 无模型也能保存。
		assert.equal((await call(route,{key,jd,expectedJd:''})).status,200); // 同内容重试是安全的。
		const list=await (await call('/api/leads')).json(); // 原有筛选读取更新后的岗位。
		assert.equal(list.leads[0].hasJd,true); // 手工正文纳入覆盖。
		assert.equal(list.leads[0].jd,undefined); // 正文仍不会进入整个列表。
		commitScan(data_dir,[{...lead,jd:jd.repeat(3)}],{report:[{id:'example',ok:true,count:1}]}); // 后续扫描可能带来更长正文。
		const detail=await (await call('/api/leads/detail?key='+encodeURIComponent(key))).json(); // 岗位详情优先采用手工正文。
		assert.equal(detail.jd,jd); // 已补充内容保持原值。
		assert.equal(detail.manualJd,true); // 详情允许用户修正该版本。
		assert.equal((await call(route,{key,jd:'过时输入',expectedJd:''})).status,409); // 另一窗口不能静默覆盖。
		assert.equal((await call(route,{key,jd:jd+'\n更新一行',expectedJd:jd})).status,200); // 核对当前版本后正常编辑。
		assert.equal(readJdMap(data_dir)[key],jd+'\n更新一行'); // CLI、MCP 与网页读取同一个结果。
	});
});

test('异步 PDF 打印期间探活可响应，并发满时明确拒绝',async()=>{
	const jobs=[]; // 让测试控制每个打印的完成时间。
	await withInstance(async(call)=>{
		const input={format:'pdf',document:{personal:{name:'示例同学'}}}; // 打印入口需要非空正文。
		const first=call('/api/resume/export',input); // 两个名额同时占用。
		const second=call('/api/resume/export',input); // 等待服务接受两个请求。
		try{
			for(let attempt=0;jobs.length<2&&attempt<100;attempt++) await new Promise((resolve)=>setTimeout(resolve,10)); // 仅等待测试端注册。
			assert.equal(jobs.length,2); // 第一与第二个任务都在途。
			assert.equal((await call('/api/ping')).status,200); // 打印未结束时主服务仍然响应。
			assert.equal((await call('/api/resume/export',input)).status,429); // 保持有界并发。
		}finally{
			for(const finish of jobs) finish(Buffer.from('%PDF-test')); // 释放测试任务。
			await Promise.all([first,second]); // 等待请求结束以清理服务。
		}
		assert.equal((await first).status,200); // 确认已有任务能完成。
		assert.equal((await second).status,200); // 名额满时已有任务不受影响。
	},{printPdf:()=>new Promise((resolve)=>jobs.push(resolve))}); // 只替代本机浏览器子进程。
});

test('投递快照保留历史正文，即使原档案已修改或删除',async()=>{
	await withInstance(async(call,data_dir)=>{
		const key='example:application'; // 真实投递接口从岗位池取目标。
		commitScan(data_dir,[{key,sourceId:'example',company:'示例公司',title:'后端实习',city:'南京'}]); // 写入虚构岗位。
		const {resume}=await (await call('/api/resume/mine',{title:'投递版本',document:{personal:{name:'原始简历内容'}}})).json(); // 设置要给该岗位使用的版本。
		const applied=await (await call('/api/apply',{key,resumeId:resume.id})).json(); // 同时保存投递和简历快照。
		const app=applied.apps[0]; // 读取新建的投递记录。
		assert.equal(app.status,'applied'); // 快照不妨碍投递状态。
		assert.equal(app.resumeSnapshots.length,1); // 详情可找到实际版本。
		assert.equal((await call('/api/resume/mine/delete',{id:resume.id})).status,200); // 删除当前工作稿。
		const params={appId:app.id,snapshotId:app.resumeSnapshots[0].id,format:'md'}; // 使用投递 ID 和快照 ID 取历史稿。
		const historical=await call('/api/resume/export',{...params,document:{personal:{name:'更改过的内容'}}}); // 尝试同时提交其他正文。
		assert.equal(await historical.text(),'# 原始简历内容'); // 始终导出冻结版本。
		assert.equal((await call('/api/resume/export',{...params,appId:'missing'})).status,404); // 不能跨投递匹配快照。
	});
});

test('主流程集成：记录岗位、冻结简历、安排面试和待办后在今天页可见',async()=>{
	await withInstance(async(call,data_dir)=>{
		const key='example:complete-journey'; // 使用同一条真实岗位池记录贯穿工作流。
		commitScan(data_dir,[{key,sourceId:'example',company:'流程示例公司',title:'后端实习',city:'南京',url:'https://example.test/job'}]); // 从发现的岗位开始。
		const {resume}=await (await call('/api/resume/mine',{title:'后端实习投递版',markdown:'# 流程验收简历\n\n## 项目经历\n- 实现服务端项目'})).json(); // 准备真实可用的简历版本。
		const state=await (await call('/api/apply',{key,resumeId:resume.id,resumeUpdatedAt:resume.updatedAt})).json(); // 实际投递并冻结材料。
		assert.equal(state.apps.length,1); // 同一岗位只有一条投递。
		assert.equal(state.apps[0].resumeSnapshots.length,1); // 台账能追溯实际使用版本。
		const app_id=state.apps[0].id; // 后续行程关联到同一投递。
		const interview_day=new Date(); // 根据测试当天创建未来行程。
		interview_day.setDate(interview_day.getDate()+1); // 明天的行程应进入近期提醒。
		const day_text=[interview_day.getFullYear(),String(interview_day.getMonth()+1).padStart(2,'0'),String(interview_day.getDate()).padStart(2,'0')].join('-'); // 稳定生成本地年月日。
		assert.equal((await call('/api/events',{type:'schedule',appId:app_id,data:{at:day_text}})).status,200); // 安排面试日期。
		assert.equal((await call('/api/events',{type:'todo',todoId:'journey-followup',data:{title:'面试后询问结果',date:day_text,appId:app_id}})).status,200); // 记下关联的跟进事项。
		const detail=await (await call('/api/state')).json(); // 通过页面实际读取的数据入口验收。
		assert.equal(detail.apps[0].due,day_text); // 面试安排能回到看板。
		assert.equal(detail.today.due[0].id,app_id); // 明日面试出现在今天页的近期行动。
		assert.equal(detail.todos.find((item)=>item.id==='journey-followup').appId,app_id); // 待办明确关联岗位。
		assert.ok(detail.history[app_id].some((item)=>item.type==='resumeSnapshot')); // 投递历史包含快照事件。
	});
});

test('补绑快照拒绝旧版本，重复和并行提交只保留一个快照',async()=>{
	await withInstance(async(call,data_dir)=>{
		const key='example:bind-version'; // 独立岗位用于补绑。
		commitScan(data_dir,[{key,company:'示例公司',title:'后端实习'}]); // 先记录岗位。
		const {apps:[app]}=await (await call('/api/apply',{key})).json(); // 已投但暂时没有材料。
		const {resume}=await (await call('/api/resume/mine',{markdown:'# 初版'})).json(); // 保存时留住初版修订号。
		const {resume:updated}=await (await call('/api/resume/mine/update',{id:resume.id,markdown:'# 改版'})).json(); // 模拟另一窗口改稿。
		const binding={appId:app.id,resumeId:resume.id}; // 使用补绑入口。
		assert.equal((await call('/api/applications/resume',{...binding,resumeUpdatedAt:resume.updatedAt})).status,409); // 拒绝选稿后发生的改动。
		const checked={...binding,resumeUpdatedAt:updated.updatedAt}; // 重新核对新版本。
		const responses=await Promise.all([call('/api/applications/resume',checked),call('/api/applications/resume',checked)]); // 模拟两个页面同时确认。
		assert.deepEqual(responses.map((response)=>response.status),[200,200]); // 同版本重试均成功。
		await call('/api/resume/mine/delete',{id:resume.id}); // 工作稿删除后仍能重试已保存请求。
		const {apps:[after]}=await (await call('/api/applications/resume',checked)).json(); // 再次确认原版本。
		assert.deepEqual(after.resumeSnapshots.map((item)=>item.revision),[updated.updatedAt]); // 只留下用户核对过的一个版本。
	});
});

test('另一个页面先记录投递时，带简历的确认可以补上缺失快照',async()=>{
	await withInstance(async(call,data_dir)=>{
		const key='example:apply-race'; // 模拟两个页面打开同一岗位。
		commitScan(data_dir,[{key,company:'示例公司',title:'后端实习'}]); // 写入测试岗位。
		const {resume}=await (await call('/api/resume/mine',{markdown:'# 实际投递版'})).json(); // 用户选择实际使用的简历。
		const {resume:other}=await (await call('/api/resume/mine',{markdown:'# 其他版本'})).json(); // 另一个页面可能选不同稿。
		const {apps:[original]}=await (await call('/api/apply',{key})).json(); // 第一页先提交仅记录岗位。
		const body={key,resumeId:resume.id,resumeUpdatedAt:resume.updatedAt}; // 第二页提交之前选好的版本。
		const {apps}=await (await call('/api/apply',body)).json(); // 复用已投记录并补绑。
		assert.equal(apps.length,1); // 仍只有一条投递。
		assert.equal(apps[0].id,original.id); // 沿用首次写入的记录。
		assert.equal(apps[0].appliedAt,original.appliedAt); // 不改投递日期。
		assert.deepEqual(apps[0].resumeSnapshots.map((item)=>item.resumeId),[resume.id]); // 确认实际选中的版本落盘。
		assert.equal((await call('/api/apply',{key,resumeId:other.id,resumeUpdatedAt:other.updatedAt})).status,409); // 不静默忽略不同稿件。
	});
});

test('旧收藏转投递沿用原记录并补齐岗位键，同名异地岗位独立',async()=>{
	await withInstance(async(call,data_dir)=>{
		const lead={key:'example:legacy-shortlist',company:'示例公司',title:'后端实习',city:'南京',url:'https://example.test/jobs/nanjing'}; // 旧版数据没有岗位键。
		const other={...lead,key:'example:shanghai-shortlist',city:'上海'}; // 同链接的异地岗位不能误认。
		commitScan(data_dir,[lead,other]); // 现在的岗位池已有唯一键。
		const at='2026-12-01T00:00:00.000Z'; // 模拟升级前已有的记录。
		const {key,...data}=lead; // 旧版只保存岗位字段。
		appendEvents(join(data_dir,'events.jsonl'),[{at,type:'capture',appId:'legacy-shortlist',data},{at,type:'transition',appId:'legacy-shortlist',to:'shortlisted'},{at,type:'note',appId:'legacy-shortlist',data:{text:'已有备注'}}]); // 保留收藏历史。
		const detail=await (await call('/api/leads/detail?key='+encodeURIComponent(key))).json(); // UI 和写入使用相同匹配。
		assert.equal(detail.applicationId,'legacy-shortlist'); // 详情找回旧收藏。
		const {apps:[applied]}=await (await call('/api/apply',{key})).json(); // 旧收藏转投递。
		assert.equal(applied.id,'legacy-shortlist'); // 不新建重复记录。
		assert.equal(applied.leadKey,key); // 事件重放后仍有稳定关联。
		assert.equal(applied.notes[0].text,'已有备注'); // 保留已有历史。
		const {apps}=await (await call('/api/apply',{key:other.key})).json(); // 另一个城市仍可独立投递。
		assert.equal(apps.length,2); // 只计两条实际岗位。
		assert.equal(apps.find((item)=>item.leadKey===other.key).city,'上海'); // 不跨城市复用旧收藏。
	});
});

test('回收站恢复旧简历的原 ID 和正文，拒绝陈旧页面修改',async()=>{
	await withInstance(async(call,data_dir)=>{
		const key='example:resume-trash'; // 使用真实岗位入口测试选稿限制。
		commitScan(data_dir,[{key,sourceId:'example',company:'示例公司',title:'后端实习'}]); // 虚构岗位。
		const markdown='# 旧版简历\n\n## 项目经历\n- 保留旧内容'; // 验证未迁移的 Markdown 档案。
		const {resume}=await (await call('/api/resume/mine',{title:'旧版草稿',markdown})).json(); // 使用旧格式创建。
		const id=resume.id; // 恢复使用原 ID。
		const removed=await (await call('/api/resume/mine/delete',{id,expectedUpdatedAt:resume.updatedAt})).json(); // 删除即移到回收站。
		assert.equal(removed.used,0); // 释放在用容量。
		assert.equal(removed.trash[0].id,id); // 列表仍可恢复原稿件。
		assert.equal((await call('/api/resume/mine/one?id='+id)).status,404); // 回收站不在编辑入口暴露正文。
		assert.equal((await call('/api/apply',{key,resumeId:id})).status,400); // 已删除的草稿不能选来投递。
		assert.equal((await call('/api/resume/mine/update',{id,markdown:'# 意外覆盖',expectedUpdatedAt:resume.updatedAt})).status,409); // 已开窗口也不能写入回收站。
		const restored=await (await call('/api/resume/mine/restore',{id,expectedUpdatedAt:removed.trash[0].updatedAt})).json(); // 核对回收站版本并恢复。
		assert.equal(restored.resumes[0].id,id); // 回到原档案。
		assert.equal(restored.trash.length,0); // 同一稿件不会出现在多个位置。
		const current=await (await call('/api/resume/mine/one?id='+id)).json(); // 重新载入后读取正文。
		assert.equal(current.markdown,markdown); // 保留旧版正文和原文。
		assert.equal((await call('/api/resume/mine/update',{id,markdown:'# 旧窗口正文',expectedUpdatedAt:resume.updatedAt})).status,409); // 恢复后旧修订仍然无效。
	});
});

test('示例稿核对后才能导出或绑定，预览仍可使用',async()=>{
	await withInstance(async(call,data_dir)=>{
		const key='example:sample-review'; // 从独立的虚构岗位验证记录投递。
		commitScan(data_dir,[{key,sourceId:'example',company:'示例公司',title:'Java 实习'}]); // 走真实岗位存储。
		const {resume}=await (await call('/api/resume/apply',{direction:'java',includeSample:true})).json(); // 使用模板入口创建示例稿。
		const {id,document}=resume; // 验证列表和编辑器的两种导出参数。
		const list=async()=>(await (await call('/api/resume/mine')).json()).resumes; // 读取标记是否持久化。
		assert.equal((await list())[0].sampleDraft,true); // 列表能禁用示例稿操作。
		assert.equal((await call('/api/resume/export',{id,format:'md'})).status,409); // 列表下载受限。
		assert.equal((await call('/api/resume/export',{document,format:'pdf'})).status,409); // 编辑中的 PDF 下载受限。
		assert.equal((await call('/api/resume/export',{id,format:'html',inline:true})).status,200); // 仍可编辑并预览。
		assert.equal((await call('/api/apply',{key,resumeId:id})).status,409); // 不写下错误的投递材料。
		assert.equal((await (await call('/api/state')).json()).apps.length,0); // 拒绝时整个操作保持原状。
		const recorded=await (await call('/api/apply',{key})).json(); // 用户仍可仅记录岗位。
		const binding={appId:recorded.apps[0].id,resumeId:id}; // 验证已有投递的补绑定。
		assert.equal((await call('/api/applications/resume',binding)).status,409); // 已有投递也拒绝示例。
		const edited={...document,sampleDraft:false,personal:{...document.personal,name:'测试稿名称'}}; // 模拟普通编辑遗漏标记。
		const saved=await (await call('/api/resume/mine/update',{id,document:edited,expectedUpdatedAt:resume.updatedAt})).json(); // 普通保存。
		assert.equal(saved.resume.document.sampleDraft,true); // 标记须显式确认才解除。
		assert.equal((await call('/api/resume/mine/update',{id,document:edited,expectedUpdatedAt:resume.updatedAt,reviewSample:true})).status,409); // 过期页面不能转换。
		const reviewed=await call('/api/resume/mine/update',{id,document:edited,expectedUpdatedAt:saved.resume.updatedAt,reviewSample:true}); // 核对最新版本后确认。
		assert.equal(reviewed.status,200); // 正式稿状态已保存。
		assert.equal((await list())[0].sampleDraft,false); // 重新载入列表也显示正式状态。
		assert.match(await (await call('/api/resume/export',{id,format:'md'})).text(),/测试稿名称/); // 下载正式稿的当前内容。
		assert.equal((await call('/api/applications/resume',binding)).status,200); // 核对完成后正常绑定。
	});
});

test('三个同名岗位各有定向稿，投递校验岗位和保存版本',async()=>{
	await withInstance(async(call,data_dir)=>{
		const keys=['example:nanjing','example:shanghai','example:hangzhou']; // 使用三个独立岗位键。
		const cities=['南京','上海','杭州']; // 公司与岗位名称相同，城市不同。
		commitScan(data_dir,keys.map((key,index)=>({key,sourceId:'example',company:'示例公司',title:'后端实习',city:cities[index]}))); // 同名岗都从真实岗位池进入。
		const document={personal:{name:'通用基础稿'}}; // 同一份基础内容供三份简历复用。
		const base=await (await call('/api/resume/mine',{title:'基础简历',document})).json(); // 创建不关联岗位的母稿。
		const drafts=[]; // 保留岗位各自返回的版本。
		for(const leadKey of keys){
			const created=await (await call('/api/resume/mine',{leadKey,document:base.resume.document,source:'copy'})).json(); // 复制通用稿到各岗位。
			drafts.push(created.resume); // 保存每个独立草稿的 ID。
		}
		const list=await (await call('/api/resume/mine')).json(); // 模拟刷新后重新读取持久化列表。
		assert.equal(new Set(drafts.map((item)=>item.id)).size,3); // 确认草稿互相独立。
		assert.deepEqual(list.resumes.filter((item)=>item.jobTarget).map((item)=>item.jobTarget.key),keys); // 关联按岗位键恢复。
		assert.equal(list.resumes.find((item)=>item.id===base.resume.id).jobTarget,undefined); // 母稿保持通用。
		assert.equal((await call('/api/resume/mine',{leadKey:'missing',document})).status,404); // 拒绝无效岗位关联。
		assert.equal((await call('/api/apply',{key:keys[0],resumeId:drafts[1].id})).status,409); // 其他城市的定向稿不能误投。
		const shortlisted=await (await call('/api/leads/shortlist',{key:keys[0]})).json(); // 收藏目标岗位。
		const applied_id=shortlisted.apps[0].id; // 投递后继续沿用同一记录。
		const update=await (await call('/api/resume/mine/update',{id:drafts[0].id,document:{personal:{name:'南京定向材料'}}})).json(); // 在选择之后更新文件。
		const original={key:keys[0],resumeId:drafts[0].id,resumeUpdatedAt:drafts[0].updatedAt}; // 模拟详情页持有旧版本。
		assert.equal((await call('/api/resume/export',{id:original.resumeId,resumeUpdatedAt:original.resumeUpdatedAt,format:'md'})).status,409); // 旧详情不能静默导出新稿。
		assert.equal((await call('/api/apply',original)).status,409); // 旧详情不能静默绑定新稿。
		const applied=await (await call('/api/apply',{...original,resumeUpdatedAt:update.resume.updatedAt})).json(); // 用户重新选择后保存实际稿。
		assert.equal(applied.apps.length,1); // 收藏与正式投递共用同一条。
		assert.equal(applied.apps[0].id,applied_id); // 原投递历史保留。
		assert.equal(applied.apps[0].leadKey,keys[0]); // 同名岗不会混用状态。
		const [snapshot]=applied.apps[0].resumeSnapshots; // 查到投递实际使用的版本。
		assert.equal(snapshot.resumeId,drafts[0].id); // 快照记下原草稿标识。
		assert.equal(snapshot.revision,update.resume.updatedAt); // 快照记下精确版本。
		const retried=await (await call('/api/apply',{...original,resumeUpdatedAt:update.resume.updatedAt})).json(); // 模拟重复点击和客户端重试。
		assert.equal(retried.apps[0].resumeSnapshots.length,1); // 重试不会重复生成快照。
		assert.equal((await call('/api/applications/resume',{appId:applied_id,resumeId:drafts[1].id})).status,409); // 已投详情同样拒绝其他岗位的稿件。
	});
});

test('网页编辑求职档案，保留旧资料并可供简历按项复用',async()=>{
	await withInstance(async(call,data_dir)=>{
		const file=join(data_dir,'profile.json'); // 模拟已通过 CLI 建立的档案。
		const legacy={...PROFILE_TEMPLATE,internships:[{org:'示例团队',role:'开发实习生',bullets:['搭建测试环境']}],constraints:{...PROFILE_TEMPLATE.constraints,months:3}}; // 旧资料和默认占位混在同一个文件中。
		await writeFile(file,JSON.stringify(legacy),'utf8'); // 保持真实的本地存放路径。
		const editor=await (await call('/api/profile/editor')).json(); // 用户打开可视化编辑器。
		assert.equal(editor.value.contact.name,''); // 表单不展示占位符。
		assert.deepEqual(editor.value.projects,[]); // 旧空项目不会出现在表单。
		assert.equal(editor.value.internships,undefined); // 接口只暴露可编辑字段。
		const value={...editor.value,contact:{...editor.value.contact,name:'测试同学',graduation:'2028-07'},skills:['Java'],projects:[{name:'示例服务',stack:['Java'],bullets:['部署演示服务']}]}; // 填写需要跨简历复用的资料。
		const invalid={...value,projects:[{name:'',stack:['Java'],bullets:[]}]}; // 项目有内容时必须有名称。
		assert.equal((await call('/api/profile/editor',{revision:editor.revision,value:invalid})).status,400); // 失败不应改动原文件。
		assert.equal(await readFile(file,'utf8'),JSON.stringify(legacy)); // 验证原始字节保留。
		assert.equal((await call('/api/profile/editor',{revision:editor.revision,value})).status,200); // 无需配置模型。
		assert.equal((await call('/api/profile/editor',{revision:editor.revision,value})).status,409); // 旧标签页不能覆盖已保存版本。
		const reopened=await (await call('/api/profile/editor')).json(); // 页面刷新可恢复已保存内容。
		assert.equal(reopened.value.projects[0].name,'示例服务'); // 恢复刚填写的项目。
		const stored=JSON.parse(await readFile(file,'utf8')); // 检查 CLI 读取的档案。
		assert.deepEqual(stored.internships,legacy.internships); // 网页表单保留其他资料。
		assert.equal(stored.constraints.months,3); // 不覆盖求职偏好。
		assert.equal(stored.constraints.graduationMonth,7); // 届别过滤使用正确月份。
		const profile=await (await call('/api/resume/workbench/profile')).json(); // 仍走原有的简历资料填充端点。
		assert.equal(profile.personal.name,'测试同学'); // 网页保存内容可在另一份简历中选用。
		assert.equal(profile.sections.find((item)=>item.kind==='projects').items[0].title,'示例服务'); // 保留真实项目。
		assert.equal((await (await call('/api/resume/mine')).json()).used,0); // 档案保存不会自动创建或改写简历。
	});
});

test('旧 Markdown 的多段引用和行内样式进入正式排版',async()=>{
	await withInstance(async(call)=>{
		const source='# 示例同学\n\n## 项目经历\n> 第一段\n> 第二段\n### 项目名称\n- **交付成果**'; // 含多个旧版导入边界。
		const value=await (await call('/api/resume/import',{name:'example.md',data:Buffer.from(source).toString('base64')})).json(); // 只解析，不创建档案。
		assert.equal(value.document.sections[0].note,'第一段\n第二段'); // 段落和顺序不丢失。
		assert.equal((await (await call('/api/resume/mine')).json()).used,0); // 解析阶段不保存。
		const html=await (await call('/api/resume/export',{document:value.document,format:'html',inline:true})).text(); // 正式排版保留解析结果。
		assert.match(html,/第一段.*第二段/); // 两段都进入成品。
		assert.match(html,/<strong>交付成果<\/strong>/); // Markdown 加粗进入最终外观。
	});
});
