// 本地解析一条岗位分享或从表格复制的一行，未识别字段交给用户核对。
export function parse_contact(raw:string){ // 原文仅用于预览。
	const content=raw.trim().replace(/\r\n?/g,'\n') // 统一换行。
	const links=content.match(/https?:\/\/[^\s<>，。；）】]+/gi)??[] // 不访问外部链接。
	const fields={company:'',title:'',city:'',salary:'',url:links[0]??''} // 只输出登记字段。
	const body=content.replace(/https?:\/\/[^\s<>，。；）】]+/gi,'').trim() // 避免链接参与职位匹配。
	const columns=body.split(/\t|[|｜]/).map(value=>value.trim()) // 保留中间空列。
	if(columns.some(value=>['公司名称','公司','岗位名称','职位名称','职位','城市','工作城市','薪资','薪资范围'].includes(value)))throw new Error('检测到表头，请复制岗位数据行，不要复制表头。') // 防止把表头误存成岗位。
	const share=body.match(/【(.+?)招聘(.+?)】/) // 识别常见分享标题。
	const names={company:'公司名称|公司|企业名称|企业',title:'岗位名称|岗位|职位名称|职位',city:'工作城市|工作地点|城市|地点',salary:'薪资范围|薪资|月薪|待遇'} // 支持全角冒号。
	const labels=Object.values(names).join('|') // 下一标签标志当前字段结束。
	const lines=body.replace(new RegExp('('+labels+')\\s*[:：]','g'),'\n$1:').split('\n') // 支持同一行多个标签。
	for(const key of Object.keys(names) as Array<keyof typeof names>){ // 按标签提取。
		const rule=new RegExp('^(?:'+names[key]+'):(.+)$') // 不猜测自由正文。
		const values=lines.map(line=>line.trim().match(rule)?.[1]?.trim()).filter(Boolean) // 跳过空字段。
		if(values.length>1)throw new Error('检测到多个岗位或重复字段，请每次粘贴一条。') // 避免混合记录。
		fields[key]=values[0]??'' // 缺失时保持为空。
	} // 完成标签识别。
	if(links.length>1||(body.match(/【[^】]*招聘/g)??[]).length>1)throw new Error('请一次粘贴一个岗位和一个链接。') // 多来源要求拆分。
	if(share){ // 分享标题优先补齐缺失字段。
		fields.company||=share[1].trim() // 保留公司简称。
		fields.title||=share[2].trim() // 保留岗位原名。
	}else if(!body.includes('\n')&&columns.length>=2&&columns.length<=5&&!fields.company&&!fields.title){ // 表格列顺序与界面一致。
		;[fields.company,fields.title,fields.city='',fields.salary='']=columns // 复制一行即可。
	} // 其他格式保留手工输入。
	fields.salary||=body.match(/\d+(?:\.\d+)?\s*[kK千万元]?\s*[-~至–—]\s*\d+(?:\.\d+)?\s*(?:[kK千万元]|元\/天)(?:·\d+薪)?/)?.[0]??'' // 只识别明确标注单位的区间。
	return fields // 不提交原文。
}

export type ContactFields=ReturnType<typeof parse_contact> // 单条与批量共用核对字段。
type PriorJob=Pick<ContactFields,'company'|'title'>&Partial<ContactFields>&{status:string} // 仅匹配岗位信息。
export type ContactCandidate={line:number,fields:ContactFields,original:string,jd?:string,error?:string,image?:File,preview?:string} // 截图保留本地文件以支持预览与重试。
const clean=(value='')=>value.trim().toLowerCase() // 忽略名称周围空白和大小写。
function job_link(value=''){ // BOSS 职位详情的追踪参数不影响身份。
	try{ // 保留其他网站的查询参数。
		const link=new URL(value) // 只解析本地字符串。
		if(!['http:','https:'].includes(link.protocol)||link.username||link.password)return '' // 排除非网页地址。
		if(/(^|\.)zhipin\.com$/.test(link.hostname)&&/^\/job_detail\/[^/]+\.html$/.test(link.pathname))return link.pathname // 区分职位编号大小写。
		return link.origin+link.pathname+link.search // 忽略页面锚点。
	}catch{return ''} // 无效地址留待修改。
} // 完成链接归一。
export function review_contacts(raw:string,existing:PriorJob[],extra:ContactCandidate[]=[]){ // 合并文字和截图结果。
	const lines=raw.split(/\r\n?|\n/) // 保留原始行号，便于用户定位。
	const visible=lines.map((line,index)=>({line,index})).filter(item=>item.line.trim()) // 空白行只用于分隔岗位。
	if(raw.length>60000||visible.length>500)throw new Error('每次最多 500 行、6 万字，请拆分后再试。') // 限制单次操作规模。
	const shares=[...raw.matchAll(/【[^】]*招聘[^】]*】/g)] // BOSS 分享卡可连续粘贴。
	let blocks:Array<{line:number,text:string}>=[] // 统一转换成逐条核对块。
	if(shares.length>1){ // 多条分享卡无需手动补空行。
		blocks=shares.map((match,index)=>{ // 以每条分享标题作为新岗位起点。
			const start=match.index??0 // 保留原文定位。
			const end=shares[index+1]?.index??raw.length // 下一分享卡之前都属于当前岗位。
			const prefix=index===0?raw.slice(0,start):'' // 首条之前的复制提示并入首项。
			const text=prefix+raw.slice(start,end) // 保留职位描述和链接。
			return {line:raw.slice(0,start).split(/\r\n?|\n/).length,text} // 显示原文起始行。
		}) // 完成分享卡拆分。
	}else if(shares.length===1){ // 单条岗位描述中的空行属于原文段落。
		blocks=[{line:1,text:raw.trim()}] // 完整保留职位描述。
	}else if(visible.some(item=>item.line.includes('\t'))||visible.length>0&&!visible.some(item=>/(?:公司|岗位|职位|城市|地点|薪资)\s*[:：]/.test(item.line))&&visible.filter(item=>/[|｜]/.test(item.line)).length*2>=visible.length){ // 表格中缺列的坏行仍单独显示。
		blocks=visible.map(item=>({line:item.index+1,text:item.line})) // 保持逐行核对。
	}else{ // 自然语言分享按空行分块，字段行合并解析。
		let start=-1 // 记录当前岗位首行。
		let text:string[]=[] // 保留当前岗位的全部文本。
		const flush=()=>{ // 空行或文件结尾封存一条。
			if(start<0)return // 连续空行不产生空记录。
			blocks.push({line:start+1,text:text.join('\n')}) // 合并同一岗位内的多行字段。
			start=-1 // 等待下一条岗位。
			text=[] // 清理临时块。
		} // 完成当前块。
		for(const [index,line] of lines.entries()){ // 逐行识别空白分隔。
			if(!line.trim()){flush();continue} // 空行结束当前岗位。
			if(start<0)start=index // 第一行作为显示行号。
			text.push(line) // 描述行归入当前岗位。
		} // 完成所有行。
		flush() // 保存最后一条岗位。
		if(blocks.length>1&&!blocks.every(block=>{ // 只有每段都独立识别成岗位才视为空行分隔批次。
			try{const fields=parse_contact(block.text);return Boolean(fields.company&&fields.title)}catch{return false} // 单条 JD 段落不应误拆。
		})){blocks=[{line:visible[0]?.index+1||1,text:raw.trim()}]} // 其他情况保留整段岗位描述。
	} // 完成输入格式判断。
	if(blocks.length>100)throw new Error('每次最多登记 100 条岗位，请拆分后再试。') // 限制服务端写入数量。
	const candidates=blocks.map(block=>{ // 把解析错误变成可跳过的单条结果。
		try{return {line:block.line,fields:parse_contact(block.text),original:block.text}}catch(error){return {line:block.line,fields:parse_contact(''),original:block.text,error:error instanceof Error?error.message:'请检查这一条'}} // 原文保留空列以免表格字段错位。
	}) // 完成文本预解析。
	return review_contact_candidates([...candidates,...extra],existing) // 所有输入共用重复判定。
} // 文本解析不发网络请求。
export function review_contact_candidates(candidates:ContactCandidate[],existing:PriorJob[]){ // 汇总并去重所有输入方式。
	if(candidates.length>100)throw new Error('每次最多登记 100 条岗位，请拆分后再试。') // 限制单次提交数量。
	const known=[...existing] // 不改动看板数据。
	return candidates.map(candidate=>{ // 每个候选岗位单独核对。
		const row={...candidate,reason:candidate.error??''} // 保留原文和模型识别 JD。
		if(row.reason)return row // 解析失败项保留在核对列表。
		try{ // 错误只影响当前行。
			if(row.original.length>20000)throw new Error('单条原文超过 2 万字，请精简后再试。') // 与服务端限制一致。
			if(/^\s*[\t|｜]/.test(row.original))throw new Error('缺少公司名称') // 避免空首列左移。
			const job=row.fields // 缩短字段访问路径。
			if(!job.company||!job.title)throw new Error('请补齐公司和岗位') // 拒绝缺项。
			if(job.company.length>200||job.title.length>200||job.city.length>100||job.salary.length>100||job.url.length>2048)throw new Error('字段过长') // 与表单一致。
			const link=job_link(job.url) // 提取可比较的岗位链接。
			if(job.url&&!link)throw new Error('请检查岗位链接') // 无效链接不能写入。
			const candidates=known.filter(item=>{ // 保守匹配，避免合并已推进记录。
				const prior=job_link(item.url) // 已有记录也可能没有链接。
				if(clean(item.company)!==clean(job.company)||clean(item.title)!==clean(job.title))return false // 相同链接也要求名称一致。
				if(link&&prior)return link===prior // 不同岗位编号允许同名。
				return !item.city||!job.city||clean(item.city)===clean(job.city) // 无城市时保守比对。
			}) // 完成匹配。
			if(candidates.length>1)throw new Error('存在多个同名岗位，请补充城市或岗位链接。') // 不猜测复用哪条。
			if(candidates.length)row.reason=candidates[0].status==='batch'?'本批疑似重复':'台账已有相似岗位' // 已有岗位不追加备注。
			else known.push({...job,status:'batch'}) // 仅有效记录参与批内去重。
		}catch(error){row.reason=error instanceof Error?error.message:'请检查这一条'} // 明确指出失败岗位。
		return row // 输出预览。
	}) // 完成整批核对。
} // 去重只用本地台账数据。
