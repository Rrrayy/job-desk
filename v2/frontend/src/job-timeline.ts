import type {ApplicationHistoryEvent,InterviewSession} from './types' // 复用投递与面试的数据结构。
type Entry={key:string,day:string,time:string,event?:ApplicationHistoryEvent,session?:InterviewSession} // 日期未知时不伪造具体时间。
const pad=(value:number)=>String(value).padStart(2,'0') // 保证日历字段可以按字符串排序。
export function job_timeline(history:ApplicationHistoryEvent[],sessions:InterviewSession[],job_id:string){ // 统一当前岗位的历史。
	const entries:Entry[]=[] // 不修改看板已有顺序。
	for(const [index,event] of history.entries()){ // 同一时间的事件保留日志顺序。
		const date=new Date(event.at) // 日志时间换算到用户本地。
		const valid=Number.isFinite(date.getTime()) // 旧记录日期损坏仍显示事件。
		const day=valid?[date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-'):'' // 和面试日历使用同一日期。
		const time=valid?[pad(date.getHours()),pad(date.getMinutes())].join(':'):'' // 精确到分钟。
		entries.push({key:'event-'+index,day,time,event}) // 复用原始事件内容。
	} // 完成投递事件。
	for(const session of sessions){ // 已取消场次保留状态，方便追溯。
		if(!job_id||session.appId!==job_id)continue // 同一家公司也按投递区分。
		const day=session.scheduledDate||'' // 未排期显示在最后。
		entries.push({key:'session-'+session.id,day,time:day?session.time||'':'',session}) // 点击可打开原面试。
	} // 完成面试合并。
	return entries.sort((left,right)=>{ // 日期与分钟相同的日志还需比较秒和毫秒。
		const order=right.day.localeCompare(left.day)||right.time.localeCompare(left.time) // 未排期和时间待定条目仍靠后。
		if(order||!left.day)return order // 无效日期沿用原日志顺序。
		if(!left.event||!right.event)return Number(Boolean(right.event))-Number(Boolean(left.event)) // 同分钟的面试排在日志之后。
		return Date.parse(right.event.at)-Date.parse(left.event.at) // 完全相同的时间戳保留创建和推进的先后顺序。
	}) // 不改动原始日志。
} // 只读生成详情。
export function timeline_groups(entries:Entry[]){ // 将单条投递的记录分到对应视图。
	return { // 全部视图也保留旧版未知事件。
		all:entries, // 保留完整时间线。
		interviews:entries.filter(entry=>entry.session), // 包括已取消场次，便于回看。
		follow:entries.filter(entry=>['note','schedule'].includes(entry.event?.type??'')), // 备注和截止日期。
		stages:entries.filter(entry=>['capture','transition','stageCorrection'].includes(entry.event?.type??'')), // 初次登记、推进和更正。
	} // 子列表沿用完整时间线排序。
} // 分类不改动事件。
