/** 判断字符串是否对应真实存在的 YYYY-MM-DD 日历日期。 */
export function isCalendarDate(value){
	const text=String(value??''); // 保持输入类型可控。
	if(!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false; // 只接受完整日期。
	const [year,month,day]=text.split('-').map(Number); // 解析公历日期字段。
	const date=new Date(0); // 使用 UTC 避免本地时区造成日期偏移。
	date.setUTCHours(0,0,0,0); // 固定到 UTC 零点。
	date.setUTCFullYear(year,month-1,day); // 用日历运算处理闰年和月份长度。
	return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day; // 溢出日期会规范化为其他日，判为无效。
}

/** 只返回通过日历校验的 YYYY-MM-DD 值。 */
export function parseCalendarDate(value){
	const text=String(value??'').trim(); // 空白按无效日期处理。
	return isCalendarDate(text)?text:null; // 不截断时间戳或后缀。
}
