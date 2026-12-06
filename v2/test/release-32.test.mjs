import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startServer} from '../server.mjs';
import {commitScan} from '../store/leads.mjs';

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
