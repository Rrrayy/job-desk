import { parseResume } from './resume-layouts.mjs'; // 复用旧版 Markdown 的结构识别。

const headings=['教育背景','项目经历','实习经历','专业技能','获奖经历']; // 空白草稿预置可编辑分区。
const personal_keys=['name','target','email','phone','city','links','notes']; // 定义个人信息字段。
const clean=(value)=>String(value??'').trim(); // 统一清理字段首尾空白。
const lines=(value)=>clean(value).split(/\r?\n/).map(clean).filter(Boolean); // 保留多行输入的条目顺序。
const escape=(value)=>String(value??'').replace(/[&<>"']/g,(char)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char])); // 输出纯文本到 HTML。
const inline=(value)=>String(value??'').split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g).map((part)=>{ // 保留受支持的 Markdown 行内样式。
	if(part.startsWith('`')&&part.endsWith('`')&&part.length>2) return '<code>'+escape(part.slice(1,-1))+'</code>'; // 代码按文字显示。
	if(/^\*\*[^*]+\*\*$/.test(part)) return '<strong>'+escape(part.slice(2,-2))+'</strong>'; // 保留加粗效果。
	if(/^\*[^*]+\*$/.test(part)) return '<em>'+escape(part.slice(1,-1))+'</em>'; // 保留强调效果。
	return escape(part); // 其他文字不作为 HTML 解释。
}).join(''); // 拼接安全的行内节点。
const bounded=(value,min,max)=>value===''||value==null||!Number.isFinite(Number(value))?null:Math.max(min,Math.min(max,Number(value))); // 限制排版参数范围。

export function normalizeDocument(value={}){
	const input=value??{}; // 允许无内容的空白草稿。
	if(input.version!==undefined&&input.version!==1) throw new Error('这份简历使用了更新的格式'); // 避免低版本覆盖新格式。
	const personal=Object.fromEntries(personal_keys.map((key)=>[key,clean(input.personal?.[key])])); // 只保存允许的个人字段。
	const sections=Array.isArray(input.sections)?input.sections:headings.map((title)=>({title})); // 区分空白草稿和主动删空的草稿。
	return { // 返回可独立持久化的文档。
		version:1, // 标记文档格式版本。
		...(input.direction?{direction:clean(input.direction)}:{}), // 岗位身份是编辑器元数据。
		...(input.sampleDraft===true?{sampleDraft:true}:{}), // 提醒用户替换虚构内容，不输出到成品。
		personal, // 保存个人信息。
		sections:sections.map((section)=>({ // 保留模块顺序及自定义名称。
			title:clean(section?.title), // 保留模块标题。
			...(section?.kind?{kind:clean(section.kind)}:{}), // 改名或排序后仍能找到对应资料。
			...(section?.hint?{hint:clean(section.hint)}:{}), // 提示随文档保存且只在表单显示。
			note:clean(section?.note), // 保留模块说明。
			items:(Array.isArray(section?.items)?section.items:[]).map((item)=>({ // 保留同一模块内的经历顺序。
				title:clean(item?.title), // 保存机构、项目或条目名称。
				meta:clean(item?.meta), // 保存时间、职责或技术栈。
				details:clean(item?.details), // 按行保存成果和其他要点。
			})),
		})),
		style:{ // 空值采用当前版式默认值。
			font:bounded(input.style?.font,10,18), // 控制正文字号。
			lineHeight:bounded(input.style?.lineHeight,1.2,2), // 控制正文行高。
			margin:bounded(input.style?.margin,8,26), // 控制纸张边距。
		},
	};
}

function structurePlainResume(markdown){
	let text=String(markdown??'').replace(/\u00ad/g,'').replace(/[\t\u00a0]+/g,' ').trim(); // 清理 PDF 常见空白与软连字符并保留原标点。
	if(/^#{1,3}\s/m.test(text)) return normalizeImportedLines(text); // 已有 Markdown 标题时保留作者写好的结构。
	text=text.replace(/(?<=[^\s])(?=https?:\/\/)/gi,'\n'); // 先拆紧贴前文的网址，避免网址尾字母挡住下一个章节识别。
	text=text.replace(/(https?:\/\/[^\s\u00b7|｜]+?)(?=[\u4e00-\u9fff])/gi,'$1\n'); // URL 后紧接中文时结束链接字段。
	const headings=['个人信息','个人简介','教育背景','教育经历','教育情况','工作经历','工作经验','实习经历','实习经验','项目经历','项目经验','专业技能','核心技能','技能清单','技能特长','校园经历','校园实践','获奖经历','荣誉奖项','证书资质','证书','自我评价','自我介绍','个人总结','科研经历','研究经历','竞赛经历','开源经历']; // 覆盖更多常见中文简历章节名。
	for(const heading of headings){ // 先把挤在同一行的章节标题拆开。
		const pattern=new RegExp(`(?<![#\\w])${heading}(?=[:：\\s\\u4e00-\\u9fffA-Za-z0-9/]|$)`,'g'); // 只拆独立章节词，不匹配更长普通词。
		text=text.replace(pattern,`\n## ${heading}\n`); // Markdown 解析器据此建立分区。
	}
	text=text.replace(/(?<!\n)(?=(?:姓名|求职方向|求职意向|应聘岗位|目标岗位|联系电话|手机号|手机|电话|电子邮箱|邮箱|E-?mail|所在城市|期望城市|城市|个人主页|个人链接|GitHub|微信)\s*[:：])/gi,'\n'); // PDF 把联系方式标签连在一起时恢复字段边界。
	text=text.replace(/(?<!\n)\s*[•●▪◦◆]\s*/g,'\n- '); // 把常见项目符号恢复成独立要点。
	text=text.replace(/([^\s\n])(?=1[3-9]\d{9}(?!\d))/g,'$1\n'); // 从姓名或文字前拆出连续手机号。
	text=text.replace(/([^\s\n])(?=https?:\/\/)/gi,'$1\n'); // 拆出紧贴前文的网址。
	text=text.replace(/(?<=[^\s])(?=1[3-9]\d{9}(?!\d))/g,'\n'); // 中文姓名和职位后也能拆出手机号。
	text=text.replace(/(1[3-9]\d{9})(?=[A-Z0-9._%+-]+@)/gi,'$1\n'); // 手机号后紧接邮箱时切开两个字段。
	text=text.replace(/(?<![A-Z0-9._%+-])(?=[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi,'\n'); // 确保邮箱前有独立边界，不从邮箱中间切开。
	text=text.replace(/(?<![#\w])(求职方向|求职意向|目标岗位)(?![:：])/g,'\n$1：'); // 分开粘连在教育文字后的求职目标并补齐标签分隔。
	text=text.replace(/(求职方向|求职意向|目标岗位)(?![:：])/g,'$1：'); // 让无标点目标标签进入同一识别规则。
	return normalizeImportedLines(text); // 清理多栏提取常见的空白和重复换行。
}

function normalizeImportedLines(text){
	return String(text??'').replace(/[\r\t\u00a0]+/g,' ').replace(/[ \u3000]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim(); // 保留逐行结构并统一 PDF 空白。
}

function recoverSectionItems(section){
	if(section.items.some((item)=>item.title)||(!section.note&&!section.items.length)) return section; // 已有明确条目结构时不重排用户内容。
	const source_lines=[...section.note.split(/\r?\n/),...section.items.flatMap((item)=>(Array.isArray(item.bullets)?item.bullets:[]).map((bullet)=>`- ${bullet}`))].map((line)=>line.trim()).filter(Boolean); // 合并 PDF 原文与尚未归属标题的要点。
	const date_pattern=/(?:19|20)\d{2}[年./-]\d{1,2}(?:月)?\s*(?:至|到|[-–—])\s*(?:(?:19|20)\d{2}[年./-]\d{1,2}(?:月)?|至今|现在)/; // 只识别常见的起止年月格式。
	const has_structure=source_lines.some((line)=>/^[-*•●▪◦]\s*/.test(line)||date_pattern.test(line)); // 没有项目符号或时间范围时不猜条目边界。
	if(!has_structure) return section; // 不确定时把原文留在说明区。
	const items=[]; // 按确定的项目符号与时间范围分组。
	let current=null; // 保存正在累积的经历条目。
	const flush=()=>{if(current) items.push(current);current=null;}; // 收口当前条目并保持原始顺序。
	for(const source_line of source_lines){
		const bullet=/^[-*•●▪◦]\s*(.*)$/.exec(source_line); // 识别项目符号要点。
		if(bullet){
			if(!current) current={title:'',meta:'',details:''}; // PDF 可能先输出要点再输出标题。
			current.details=[current.details,bullet[1].trim()].filter(Boolean).join('\n'); // 保留每一条职责或成果。
			continue;
		}
		const date_match=date_pattern.exec(source_line); // 从合并在同一行的经历文字中提取时间范围。
		if(date_match){
			const title=source_line.replace(date_match[0],'').replace(/[|｜·,，;；]+/g,' ').trim(); // 将时间与机构或项目名称拆开。
			if(current?.title&&current.meta){flush();} // 一行出现新标题和日期时开启新经历。
			if(!current) current={title:'',meta:'',details:''}; // 接受单独成行的日期。
			if(title) current.title=title; // 保留日期前后的机构或项目文本。
			current.meta=date_match[0].trim(); // 将日期写入独立的时间字段。
			continue;
		}
		if(!current){
			current={title:source_line,meta:'',details:''}; // 第一行作为经历名称候选，供用户核对。
			continue;
		}
		if(!current.title){
			current.title=source_line; // 为前置要点补上后续识别到的条目名称。
			continue;
		}
		current.details=[current.details,source_line].filter(Boolean).join('\n'); // 其余原文作为经历描述，不丢弃内容。
	}
	flush(); // 保存最后一条经历。
	if(!items.length) return section; // 没有可恢复内容时保留原分区。
	return {...section,note:'',items}; // 结构化结果完整承接原分区文字。
}

export function documentFromMarkdown(markdown){
	const structured_markdown=structurePlainResume(markdown); // PDF 提取文字常没有换行，先恢复常见章节和联系方式边界。
	const model=parseResume(structured_markdown); // 读取可识别的 Markdown 标题、正文和要点。
	const has_structure=/^#{1,3}\s/m.test(structured_markdown)||Boolean(model.name||model.contacts.length||model.sections.length); // 有可识别字段的纯文本同样进入结构化表单。
	const extra_header=structured_markdown.split(/^##\s/m)[0].split(/\r?\n/).filter((line)=>/^\s*[-*]\s/.test(line)); // 收录旧档案首段未识别的列表。
	const first_line=structured_markdown.split(/\r?\n/).map(clean).find(Boolean)??''; // 没有姓名标题时检查独立姓名行。
	const standalone_name=/^[\p{Script=Han}]{2,5}$/u.test(first_line)?first_line:''; // 整行只有常见中文姓名时直接采纳。
	const attached_name=/^([\p{Script=Han}]{2,5})(?=[A-Z0-9+])/u.exec(first_line)?.[1]??''; // PDF 把姓名和英文岗位粘连时取开头姓名。
	const inferred_name=standalone_name||attached_name; // 保留能够明确识别的姓名候选。
	const personal={name:model.name||inferred_name,target:'',notes:''}; // 先等带标签的字段解析完成，再回退到普通副标题。
	const extra=[]; // 收录不能准确映射到独立字段的联系方式。
	for(const part of model.contacts.flatMap((line)=>line.split(/\s*[|｜]\s*/))){
		const value=part.trim(); // 先保留原始片段，未知内容仍可找回。
		const labeled=/^(姓名|求职方向|求职意向|应聘岗位|目标岗位|联系电话|电话|手机号|手机|邮箱|电子邮箱|e-?mail|城市|所在城市|期望城市|个人链接|个人主页|github|主页|网站|微信)\s*[:：]\s*(.*)$/i.exec(value); // 识别常见简历字段标签。
		const label=labeled?.[1]?.toLowerCase()??''; // 统一英文标签大小写后再映射。
		const labeled_key=/^(求职方向|求职意向|应聘岗位|目标岗位)$/.test(label)?'target':/^(联系电话|电话|手机号|手机)$/.test(label)?'phone':/^(邮箱|电子邮箱|e-?mail)$/.test(label)?'email':/^(城市|所在城市|期望城市)$/.test(label)?'city':/^(个人链接|个人主页|github|主页|网站)$/.test(label)?'links':label==='姓名'?'name':''; // 标签只能写入明确对应的字段。
		let candidate=labeled&&label!=='微信'?labeled[2].trim():value; // 未提供专用字段的联系方式保留原标签供用户核对。
		const embedded_phone=/1[3-9]\d{9}/.exec(candidate); // PDF 阅读顺序错误时手机号可能粘在姓名和岗位后。
		if(embedded_phone){
			const prefix=candidate.slice(0,embedded_phone.index).trim(); // 手机号前的短文本可能是姓名和求职方向。
			const person_prefix=/^([\p{Script=Han}]{2,4})(.*)$/u.exec(prefix); // 只从开头提取常见中文姓名形状。
			if(person_prefix&&!personal.name){
				personal.name=person_prefix[1]; // 优先补全空白姓名。
				if(!personal.target&&person_prefix[2].trim()) personal.target=person_prefix[2].trim(); // 余下英文或技术文字作为目标岗位候选。
			}else if(!personal.target&&prefix) personal.target=prefix; // 有姓名时继续保留完整目标岗位候选。
			if(!personal.phone) personal.phone=embedded_phone[0]; // 只取合法长度的手机号。
			candidate=candidate.replace(embedded_phone[0],'').trim(); // 其他未知文字仍进入可核对说明。
		}
		const key=labeled_key||(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)?'email':/^\+?[\d ()-]{7,20}$/.test(candidate)?'phone':/^(https?:\/\/|github\.com|linkedin\.com)/i.test(candidate)?'links':''); // 兼容没有标签的邮箱、电话和链接。
		if(key&&candidate&&!personal[key]) personal[key]=candidate; // 避免覆盖已有字段，并去掉识别出的标签。
		else if(candidate) extra.push(candidate); // 未知或重复片段按原样保留，不重复写已提取的手机号。
	}
	const subtitle_lines=model.subtitleLines.flatMap((line)=>line===inferred_name?[]:attached_name&&line.startsWith(attached_name)?[line.slice(attached_name.length).trim()]:[line]).filter(Boolean); // 去掉粘连姓名并保留后面的岗位信息。
	const city_names=['北京','上海','天津','重庆','南京','苏州','无锡','常州','南通','扬州','杭州','宁波','温州','合肥','福州','厦门','济南','青岛','郑州','武汉','长沙','广州','深圳','珠海','东莞','成都','西安','沈阳','大连','长春','哈尔滨','南昌','昆明','南宁','太原','石家庄']; // 只识别常见且独立出现的城市名。
	const clean_fragment=(value)=>String(value??'').replace(/^[\s·•|｜,，;；]+|[\s·•|｜,，;；]+$/g,'').trim(); // 去掉 PDF 文字串连接符。
	const normalized_subtitles=subtitle_lines.map(clean_fragment).filter(Boolean); // 清理合并布局遗留的分隔符。
	if(!personal.target) personal.target=normalized_subtitles.find((line)=>line!==inferred_name)??''; // 没有明确标签时保留岗位意向候选。
	const remaining_subtitle=normalized_subtitles.filter((line)=>line!==personal.target&&line!==inferred_name); // 保留未识别为意向的普通内容。
	const location_lines=[...remaining_subtitle,...extra.map(clean_fragment)]; // PDF 可能把省份和城市连在同一段。
	const province_names='江苏|浙江|广东|山东|安徽|福建|湖北|湖南|四川|陕西|辽宁|吉林|黑龙江|云南|山西|河北|河南|江西|贵州|甘肃'; // 仅识别常见省名开头。
	const city_match=location_lines.flatMap((line)=>city_names.map((city)=>({line,city}))).find(({line,city})=>line===city||new RegExp(`^(?:${province_names})(?:省)?${city}(?:$|[\u4e00-\u9fff])`).test(line)); // 识别独立城市或省市组合前缀。
	const section_city_match=model.sections.flatMap((section)=>[section.note,...section.items.flatMap((item)=>[item.title,item.meta,...item.bullets])].filter(Boolean)).flatMap((value)=>city_names.map((city)=>({value,city}))).find(({value,city})=>new RegExp(`^(?:${province_names})(?:省)?${city}(?=[\u4e00-\u9fff])`).test(value)); // 地点有时会粘在教育学校名称前。
	model.sections=model.sections.map(recoverSectionItems); // 用项目符号和时间边界恢复 PDF 经历条目。
	if(!personal.city&&city_match) personal.city=city_match.city; // 补全清晰且边界完整的城市文字。
	if(!personal.city&&section_city_match) personal.city=section_city_match.city; // 保留教育等内容，同时拆出明显的省市前缀。
	personal.notes=location_lines.filter((line)=>line!==city_match?.line).filter(Boolean).join('\n'); // 剩余内容可供用户人工核对。
	return normalizeDocument({ // 在打开旧档案时生成编辑模型。
		personal:has_structure?personal:{}, // 无结构原文以完整段落展示。
		sections:has_structure?model.sections.map((section)=>({ // 自定义分区也可以进入表单。
			title:section.heading,note:section.note, // 映射分区标题和说明。
			items:section.items.map((item)=>({title:item.title,meta:item.meta,details:Array.isArray(item.bullets)?item.bullets.join('\n'):item.details??''})), // 将解析与恢复后的要点保留为多行。
		})):[{title:'导入内容',note:markdown}], // 对非标准 Markdown 保留全文。
	});
}

function populatedSections(document){
	return document.sections.filter((section)=>section.note||section.items.some((item)=>item.title||item.meta||item.details)); // 正式输出省略空白模块。
}

export function documentMarkdown(document){
	const {personal}=document; // 准备旧接口、导出和模型诊断使用的文本。
	const header=[personal.name&&`# ${personal.name}`,personal.target,[personal.phone,personal.email,personal.city,personal.links].filter(Boolean).join(' | '),personal.notes]; // 汇总页首内容。
	const sections=populatedSections(document).map((section)=>[ // 输出有正文的模块。
		`## ${section.title||'未命名模块'}`,section.note, // 保留自定义说明文字。
		...section.items.flatMap((item)=>[item.title&&`### ${item.title}`,...lines(item.meta).map((line)=>`> ${line}`),...lines(item.details).map((line)=>`- ${line}`)]), // 输出可提取的项目文字。
	].filter(Boolean).join('\n'));
	return [...header,...sections].filter(Boolean).join('\n\n'); // 统一为 Markdown 文本。
}

export function documentFromProfile(profile){
	const contact=profile.contact??{}; // 从显式选中的本地档案提取个人字段。
	const entry=(title,meta,details)=>({title,meta,details:details.filter(Boolean).join('\n')}); // 将档案条目转为简历条目。
	return normalizeDocument({ // 返回供用户审核的内容。
		personal:{name:profile.name||contact.name,target:profile.headline,email:contact.email,phone:contact.phone,city:contact.city,links:(contact.links??[]).join('\n')}, // 提取页首可用字段。
		sections:[ // 同时保留各模块的名字与顺序。
			{kind:'education',title:headings[0],items:[entry(contact.school,[contact.major,contact.degree,contact.graduation].filter(Boolean).join(' · '),[])]}, // 提取教育资料。
			{kind:'projects',title:headings[1],items:(profile.projects??[]).map((item)=>entry(item.name,(item.stack??[]).join(' · '),item.bullets??[]))}, // 保留已有项目及成果。
			{kind:'internships',title:headings[2],items:(profile.internships??[]).map((item)=>entry([item.org,item.role].filter(Boolean).join(' · '),item.period,item.bullets??[]))}, // 提取实习内容。
			{kind:'skills',title:headings[3],note:(profile.skills??[]).join('、')}, // 提取技能。
			{kind:'awards',title:headings[4],items:(profile.awards??[]).map((item)=>entry(item.title,item.when,[item.detail]))}, // 提取奖项。
		],
	});
}

// 在预览和打印文档中用同一段浏览器布局逻辑按 A4 内容高度分页。
function paginate(){
	const source=document.querySelector('#resume-source'); // 读取待分配的内容块。
	const pages=document.querySelector('#resume-pages'); // 找到页面容器。
	const addPage=()=>{ // 加一张有物理尺寸的 A4 纸。
		const page=document.createElement('article'); // 创建纸张节点。
		page.className='paper'; // 应用共享的纸张样式。
		const content=document.createElement('div'); // 创建纸张的内容区。
		content.className='paper-content'; // 纸边距以外的固定测量高度。
		page.append(content); // 将内容区放进纸张。
		pages.append(page); // 让浏览器可以测量实际尺寸。
		return content; // 返回可追加正文的节点。
	};
	let page=addPage(); // 页面始终从第一张纸开始。
	for(const block of [...source.children]){
		if(page.parentElement.classList.contains('overlong')) page=addPage(); // 超长单条结束后，后续块回到标准纸张。
		const previous=page.childElementCount; // 空白页允许超长内容自然流动。
		page.append(block); // 测量真实换行后的高度。
		if(page.scrollHeight>page.clientHeight+1&&previous){
			const keep=[]; // 将紧邻正文的标题一起移动，避免标题出现在上一页末尾。
			let sibling=block.previousElementSibling; // 向前查找待一起移动的标题。
			while(sibling?.classList.contains('keep-next')){
				keep.unshift(sibling); // 维持原标题顺序。
				sibling=sibling.previousElementSibling; // 继续查找前面的标题。
			}
			if(previous>keep.length) page=addPage(); // 避免把已有内容的第一页留白。
			page.append(...keep,block); // 把标题和正文放到同一页。
		}
		if(page.scrollHeight>page.clientHeight+1) page.parentElement.classList.add('overlong'); // 允许极长单条内容自然打印分页。
	}
	source.remove(); // 移除未分页的容器。
}

export function renderResumeDocument(document,{title='简历',layout='clean'}={}){
	const {personal,style}=document; // 读取视图唯一的数据来源。
	const compact=layout==='onepage'; // 紧凑版使用较小的默认字号与间距。
	const centered=layout==='modern'; // 项目优先版使用居中抬头。
	const sidebar=layout==='sidebar'; // 将旧侧栏档案保留为可识别的深色页首样式。
	const lineMarkup=(value,class_name)=>lines(value).map((line)=>`<p class="${class_name}">${inline(line)}</p>`).join(''); // 保留导入文本受支持的行内样式。
	const contact=[personal.phone,personal.email,personal.city,...lines(personal.links)].filter(Boolean); // 只渲染已经填写的联系方式。
	const header=[personal.name&&`<h1>${escape(personal.name)}</h1>`,personal.target&&`<p class="target">${escape(personal.target)}</p>`,contact.length&&`<p class="contact">${contact.map(escape).join('　·　')}</p>`,lineMarkup(personal.notes,'note')].filter(Boolean).join(''); // 构造页首。
	const sections=populatedSections(document).map((section)=>`<h2 class="keep-next">${escape(section.title||'未命名模块')}</h2>${lineMarkup(section.note,'note')}${section.items.map((item)=>`${item.title||item.meta?`<div class="entry ${item.details?'keep-next':''}"><h3>${escape(item.title)}</h3><span>${escape(item.meta)}</span></div>`:''}${lineMarkup(item.details,'bullet')}`).join('')}`).join(''); // 按文档顺序排版各节。
	return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><title>${escape(title)}</title>
<style>
@page { size:A4; margin:0; }
* { box-sizing:border-box; }
html,body { margin:0; }
body { color:#192633; font:${style.font??(compact?12:13)}px/${style.lineHeight??1.52} "Microsoft YaHei","Noto Sans CJK SC","PingFang SC",Arial,sans-serif; overflow-wrap:anywhere; }
p,h1,h2,h3 { margin:0; }
.paper { width:210mm; min-height:297mm; padding:${style.margin??(compact?12:16)}mm; background:white; }
.paper-content { height:${297-2*(style.margin??(compact?12:16))}mm; display:flow-root; }
.overlong .paper-content { height:auto; }
.resume-head { padding-bottom:10px; border-bottom:2px solid #235346; text-align:${centered?'center':'left'}; }
h1 { color:#182e28; font-size:2em; line-height:1.2; }
${sidebar?'.resume-head { background:#183b35; color:#fff; padding:12px; } .resume-head h1,.resume-head .contact { color:#fff; }':''}
.target { margin-top:4px; font-weight:600; }
.contact,.entry span { color:#485762; font-size:.92em; white-space:pre-line; }
h2 { padding-bottom:3px; margin:${compact?8:13}px 0 3px; border-bottom:1px solid #b9cac2; color:#235346; font-size:1.13em; }
.entry { display:flex; justify-content:space-between; align-items:baseline; gap:12px; margin-top:5px; }
.entry h3 { font-size:1em; }
.entry span { text-align:right; }
.note { margin-top:3px; }
.bullet { padding-left:1em; text-indent:-1em; }
.bullet::before { content:'• '; }
@media screen { body { background:#dce5e0; } .paper { margin:0 0 14px; } }
@media print { .paper + .paper { break-before:page; } .keep-next { break-after:avoid; } .paper { min-height:296mm; padding-bottom:0; print-color-adjust:exact; } .paper:not(.overlong) { break-inside:avoid; } }
</style>
<main id="resume-pages"></main><div id="resume-source">${header?`<header class="resume-head">${header}</header>`:''}${sections}</div>
<script>(${paginate.toString()})();</script></html>`; // 用同一个分页脚本生成预览和打印文档。
}
