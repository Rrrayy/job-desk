import type {InterviewSession} from './types' // 只使用当前岗位关联的面试。
export function job_brief(sessions:InterviewSession[],job_id:string,now=new Date()){ // 以本地时间区分待面与待复盘。
	const related=sessions.filter(session=>job_id&&session.appId===job_id&&session.status!=='cancelled') // 同公司不同岗位分开。
	const day=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-') // 使用本地日历。
	const clock=[now.getHours(),now.getMinutes()].map(value=>String(value).padStart(2,'0')).join(':') // 面试按分钟排期。
	const planned=related.filter(item=>item.status==='planned'&&item.scheduledDate) // 未定日期仍在完整列表保留。
	const overdue=(item:InterviewSession)=>item.scheduledDate<day||(item.scheduledDate===day&&Boolean(item.time)&&item.time<clock) // 当日未定时间不算过期。
	const order=(item:InterviewSession)=>item.scheduledDate+' '+(item.time||'24:00') // 同日确定时间优先。
	const upcoming=planned.filter(item=>!overdue(item)).sort((left,right)=>order(left).localeCompare(order(right))) // 最近安排在前。
	const pending=planned.filter(overdue).sort((left,right)=>order(right).localeCompare(order(left))) // 最近错过的安排优先核对。
	const completed=related.filter(item=>item.status==='completed').sort((left,right)=>order(right).localeCompare(order(left))||right.updatedAt.localeCompare(left.updatedAt)) // 优先最近面试。
	const unanswered=completed.flatMap(session=>session.questions.filter(item=>!item.answer.trim()).map(item=>({session,item}))) // 仅提示确实缺少答案的问题。
	return {next:upcoming[0],pending,completed,unanswered} // 不自动变更面试状态。
} // 供档案和测试共用。
