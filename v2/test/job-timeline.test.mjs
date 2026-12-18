import test from 'node:test' // 固定输入验证时间线。
import assert from 'node:assert/strict' // 断言用户看到的顺序。
import {job_timeline,timeline_groups} from '../frontend/src/job-timeline.ts' // 使用实际合并逻辑。
test('时间线按本地日历合并，同公司不同岗位隔离，未定时间不伪造',()=>{ // 模拟跨日投递。
	const at=new Date(2026,11,18,0,15).toISOString() // 本地凌晨与 UTC 日期可能不同。
	const event={at,type:'transition',to:'applied'} // 已投事件。
	const session={id:'one',appId:'a',scheduledDate:'2026-12-18',time:'09:00'} // 同一天上午。
	const rows=job_timeline([event],[session,{...session,id:'other',appId:'b'},{...session,id:'unknown',time:''},{...session,id:'pending',scheduledDate:''}],'a') // 区分待定项。
	assert.deepEqual(rows.map(row=>row.key),['session-one','event-0','session-unknown','session-pending']) // 仅保留本岗位。
	assert.equal(rows[1].day,'2026-12-18') // 本地日期不能错位。
	assert.equal(rows.at(-1).time,'') // 未排期不显示伪时间。
}) // 结束跨日验证。
test('旧日志缺日期仍能打开，连续事件保持顺序',()=>{ // 容忍旧数据。
	const at='2026-01-01T12:00:00Z' // 同批操作。
	const rows=job_timeline([{type:'note',at:'bad'},{type:'capture',at},{type:'transition',at}],[],'a') // 创建与推进同时发生。
	assert.deepEqual(rows.map(row=>row.event.type),['capture','transition','note']) // 不倒置因果顺序。
}) // 结束兼容性验证。
test('同分钟按实际时间倒序，筛选不漏更正、日程和取消场次',()=>{ // 验证交错记录。
	const at='2026-12-18T08:10:01Z' // 同一批创建与推进。
	const events=[{type:'capture',at},{type:'transition',at},{type:'note',at:'2026-12-18T08:10:59Z'},{type:'schedule',at},{type:'stageCorrection',at},{type:'legacy',at}] // 旧记录仍可查看。
	const groups=timeline_groups(job_timeline(events,[{id:'one',appId:'a',status:'cancelled'}],'a')) // 本岗位取消的面试也可追溯。
	assert.equal(groups.all.length,7) // 未知事件保留在全部。
	assert.equal(groups.all[0].event.type,'note') // 晚发生的备注优先。
	assert.deepEqual(groups.follow.map(row=>row.event.type),['note','schedule']) // 跟进含日程。
	assert.deepEqual(groups.stages.map(row=>row.event.type),['capture','transition','stageCorrection']) // 相同时间戳按日志顺序。
	assert.equal(groups.interviews[0].session.status,'cancelled') // 取消记录未丢失。
}) // 结束筛选测试。
