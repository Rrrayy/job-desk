import test from 'node:test' // 运行档案用例。
import assert from 'node:assert/strict' // 校验岗位隔离。
import {job_brief} from '../frontend/src/job-brief.ts' // 直接验证档案计算。
const now=new Date(2026,11,18,10,30) // 本地上午十点半。
const planned={appId:'job',company:'甲',status:'planned',scheduledDate:'2026-12-18',time:'11:00',questions:[]} // 同公司多场面试。
test('档案按岗位隔离，排除取消和过期面试，今天未定时间仍保留',()=>{ // 混合日程。
	const sessions=[{...planned,time:''},{...planned,time:'09:00'},{...planned,time:'10:45',appId:'other'},{...planned,time:'10:40',status:'cancelled'},planned] // 时间乱序。
	const brief=job_brief(sessions,'job',now) // 取当前岗位。
	assert.equal(brief.next.time,'11:00') // 只选最早有效安排。
	assert.equal(brief.pending.length,1) // 过期单列。
	assert.equal(job_brief(sessions,'job',new Date(2026,11,18,12)).next.time,'') // 未定时间保留。
	assert.equal(job_brief(sessions,'',now).next,undefined) // 无岗位时不展示散落记录。
}) // 结束日程测试。
test('待补答案只取本岗位已完成面试',()=>{ // 不将未作答等同于答错。
	const session={...planned,status:'completed',questions:[{question:'索引',answer:'  '},{question:'事务',answer:'已整理'}]} // 已有部分答案。
	const brief=job_brief([session,{...session,appId:'other'}],'job',now) // 其他岗位同题排除。
	assert.deepEqual(brief.unanswered.map(entry=>entry.item.question),['索引']) // 可反查所属面试。
	assert.equal(brief.unanswered[0].session,session) // 保持跳转目标。
}) // 结束复盘测试。
