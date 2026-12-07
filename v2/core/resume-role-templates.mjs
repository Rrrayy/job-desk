import { normalizeDocument } from './resume-document.mjs'; // 与正式编辑和导出共用文档结构。
import { RESUME_DIRECTIONS, findDirection, scoreText } from './resume-templates.mjs'; // 复用已有岗位 ID 和关键词匹配。

const groups={backend:'后端与基础设施',ai:'AI 与算法',frontend:'前端与质量',ops:'运维与安全'}; // 供模板库筛选。
const examples={
	backend:{
		group:'backend',aliases:["服务端","Python 后端"], // 搜索支持岗位的常用叫法。
		sections:[["projects","服务端项目"],["internships","实习经历"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"写清接口边界、数据模型、失败处理和你负责的部分。", // 项目模块的填写提示。
		project:{"title":"预约排期服务","meta":"Node.js / PostgreSQL","details":"设计预约与取消接口，使用数据库约束拦截重复预约。\n为高峰排队和取消重试编写回归用例。"}, // 只在公开范例里使用虚构项目。
	},
	cpp:{
		group:'backend',aliases:["C++","CPP","C plus plus"], // 搜索支持岗位的常用叫法。
		sections:[["education","教育背景"],["projects","系统项目"],["skills","技术技能"]], // 按岗位安排表单和范例的顺序。
		hint:"写清负责的模块、线程模型、压测条件和性能验证方式。", // 项目模块的填写提示。
		project:{"title":"多线程日志处理器","meta":"C++20 / Linux","details":"负责有界队列和批量写入模块，验证退出时待写消息能完整落盘。\n用固定线程数和输入数据对比吞吐与延迟。"}, // 只在公开范例里使用虚构项目。
	},
	java:{
		group:'backend',aliases:["Java","Spring Boot"], // 搜索支持岗位的常用叫法。
		sections:[["internships","实习经历"],["projects","业务项目"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"写清业务流程、数据一致性和你实际承担的职责。", // 项目模块的填写提示。
		project:{"title":"订单库存服务","meta":"Java / Spring Boot / MySQL","details":"实现预留与释放流程，用唯一键保证订单重试时库存只扣一次。\n补充超时回滚与重复通知的集成测试。"}, // 只在公开范例里使用虚构项目。
	},
	go:{
		group:'backend',aliases:["Go","Golang","Go 语言"], // 搜索支持岗位的常用叫法。
		sections:[["projects","服务项目"],["practice","工程实践"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"写清服务边界、超时传播和部署验证。", // 项目模块的填写提示。
		project:{"title":"文件转码调度服务","meta":"Go / gRPC / Docker","details":"负责调度接口和取消传播，长任务收到取消后释放工作槽。\n用固定并发场景验证任务超时与重试行为。"}, // 只在公开范例里使用虚构项目。
		practice:"为容器发布编写探活检查，在测试环境演练失败回滚。", // 展示可单独写出的岗位证据。
	},
	infra:{
		group:'backend',aliases:["基础架构","中间件","Platform"], // 搜索支持岗位的常用叫法。
		sections:[["projects","基础设施项目"],["practice","性能与稳定性"],["education","教育背景"],["skills","技术技能"]], // 按岗位安排表单和范例的顺序。
		hint:"写清资源约束、容量瓶颈、可观测性与验证方法。", // 项目模块的填写提示。
		project:{"title":"多租户任务队列","meta":"Linux / Redis / Prometheus","details":"实现按租户隔离的队列配额，限制突发流量挤占共享执行资源。\n记录排队时间和任务失败率，验证突发流量结束后的恢复。"}, // 只在公开范例里使用虚构项目。
		practice:"用固定任务分布对比不同工作进程配置下的延迟。", // 展示可单独写出的岗位证据。
	},
	llm:{
		group:'ai',aliases:["大模型","RAG","LLM","AI 应用"], // 搜索支持岗位的常用叫法。
		sections:[["projects","应用项目"],["practice","评测与效果"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"交代评测集、对照方案与典型失败样例。", // 项目模块的填写提示。
		project:{"title":"课程资料检索问答","meta":"Python / 向量检索 / FastAPI","details":"实现段落引用和无证据时的拒答，支持使用原文复核答案。\n对比关键词和混合召回，记录漏召回及引用不准确的样例。"}, // 只在公开范例里使用虚构项目。
		practice:"按文档来源划分回归集，对照评估召回、引用和拒答。", // 展示可单独写出的岗位证据。
	},
	agent:{
		group:'ai',aliases:["AI Agent","智能体","Agent"], // 搜索支持岗位的常用叫法。
		sections:[["projects","Agent 项目"],["practice","工具与状态管理"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"写清工具调用失败、状态恢复和可观测性。", // 项目模块的填写提示。
		project:{"title":"客服工单分派助手","meta":"Python / 状态机 / 结构化输出","details":"将检索与建议分派封装为有超时的工具，保留失败状态以便人工复核。\n注入工具异常，验证重试和恢复不会重复创建工单。"}, // 只在公开范例里使用虚构项目。
		practice:"记录状态迁移、工具延迟和错误原因，便于回放失败路径。", // 展示可单独写出的岗位证据。
	},
	algorithm:{
		group:'ai',aliases:["算法","机器学习","ML"], // 搜索支持岗位的常用叫法。
		sections:[["projects","算法项目"],["practice","实验与评估"],["education","教育背景"],["skills","技术技能"]], // 按岗位安排表单和范例的顺序。
		hint:"交代数据划分、基线模型、评价指标和误差分析。", // 项目模块的填写提示。
		project:{"title":"商品检索排序实验","meta":"Python / PyTorch","details":"以关键词打分为基线，训练排序模型并按查询划分训练与验证集。\n比较 NDCG 与推理耗时，核对长尾查询的错误样例。"}, // 只在公开范例里使用虚构项目。
		practice:"控制数据划分和模型配置，复跑实验并记录误差来源。", // 展示可单独写出的岗位证据。
	},
	frontend:{
		group:'frontend',aliases:["前端","全栈","React","Vue"], // 搜索支持岗位的常用叫法。
		sections:[["projects","前端项目"],["practice","交互与性能"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"写清交付的交互、兼容性要求和性能测量。", // 项目模块的填写提示。
		project:{"title":"校园活动报名台","meta":"TypeScript / React / Vite","details":"实现表单反馈、报名记录和键盘导航，覆盖窄屏与弱网状态。\n用浏览器性能面板定位列表渲染瓶颈并验证调整。"}, // 只在公开范例里使用虚构项目。
		practice:"用真实浏览器覆盖键盘提交、加载失败和移动端布局。", // 展示可单独写出的岗位证据。
	},
	test:{
		group:'frontend',aliases:["测试开发","测开","QA","SDET"], // 搜索支持岗位的常用叫法。
		sections:[["projects","测试项目"],["practice","自动化与质量实践"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"交代覆盖范围、回归规则和发现的问题。", // 项目模块的填写提示。
		project:{"title":"预约接口回归体系","meta":"Pytest / Playwright / CI","details":"建立预约、取消和重复提交的用例集，固定时间与测试数据。\n发现并复现重复确认问题，补充用例验证修复。"}, // 只在公开范例里使用虚构项目。
		practice:"按提交触发核心回归，对失败结果保留日志和截图。", // 展示可单独写出的岗位证据。
	},
	ops:{
		group:'ops',aliases:["运维","SRE","DevOps"], // 搜索支持岗位的常用叫法。
		sections:[["practice","运维与发布实践"],["projects","运维项目"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"写清部署流程、告警信号、故障恢复和验证。", // 项目模块的填写提示。
		project:{"title":"应用发布与告警面板","meta":"Kubernetes / Prometheus / CI/CD","details":"为发布流水线配置探活和失败停止条件。\n演练实例异常，核对告警到达和回滚后的可用性。"}, // 只在公开范例里使用虚构项目。
		practice:"整理版本回退步骤，结合指标和日志确认服务恢复。", // 展示可单独写出的岗位证据。
	},
	security:{
		group:'ops',aliases:["安全开发","网络安全","安全"], // 搜索支持岗位的常用叫法。
		sections:[["projects","安全工程项目"],["practice","安全验证"],["skills","技术技能"],["education","教育背景"]], // 按岗位安排表单和范例的顺序。
		hint:"描述风险范围、加固方案和修复验证。", // 项目模块的填写提示。
		project:{"title":"内部服务权限治理","meta":"RBAC / 审计日志","details":"梳理服务角色与资源权限，为权限变更记录可追溯的审计日志。\n通过权限矩阵验证拒绝路径和管理员审批流程。"}, // 只在公开范例里使用虚构项目。
		practice:"复核权限回归结果，记录已修复项与剩余误报。", // 展示可单独写出的岗位证据。
	},
}; // 岗位专属结构和虚构项目。

const hints={ // 通用栏位提示仅用于编辑器。
	education:'填写学校、专业和毕业时间，可补与该岗位相关的课程或研究。',
	internships:'填写部门、岗位、实习时间和你独立完成的工作。',
	skills:'按类别列出你能讲清并在实践中使用的技能。',
	practice:'说明验证环境、具体做法和观察结果，注明衡量口径。',
};

export function listRoleTemplates(){
	return RESUME_DIRECTIONS.map((direction)=>{ // 使用与旧方向接口一致的顺序。
		const spec=examples[direction.key]; // 每个岗位有自己的模板配置。
		return {id:direction.key,title:direction.label.replace(/模板$/,''),target:direction.target,group:groups[spec.group],aliases:spec.aliases,layout:direction.defaultLayout,sections:spec.sections.map(([,title])=>title)}; // 列表只返回公开信息。
	});
}

export function roleTemplateDocument(direction_id,{sample=false}={}){
	const direction=findDirection(direction_id); // 从已有岗位目录读取显示名称。
	const spec=examples[direction_id]; // 从工作台配置读取结构。
	if(!direction||!spec) throw new Error('找不到这个简历方向'); // 拒绝未知岗位。
	const content=sample?{ // 范例内容只在明确渲染示例时取用。
		projects:{items:[spec.project]},
		practice:{note:spec.practice},
		skills:{note:spec.project.meta.replaceAll(' / ','、')},
		education:{items:[{title:'示例大学',meta:'计算机科学与技术 · 本科',details:'数据结构、操作系统、计算机网络'}]},
		internships:{items:[{title:'示例科技 · 后端开发实习生',meta:'2025.07 至 2025.10',details:'为接口补充输入边界测试，记录回归步骤和修复结果。'}]},
	}:{}; // 草稿从空白正文开始。
	return normalizeDocument({
		direction:direction.key, // 保留岗位身份供明确选择的档案填充使用。
		personal:sample?{name:'样例同学',target:direction.target,email:'sample@example.com'}:{}, // 用户字段由本人填写。
		sections:spec.sections.map(([kind,title])=>({kind,title,hint:kind==='projects'?spec.hint:hints[kind],...content[kind]})), // 示例和草稿的模块一一对应。
	});
}

export function compareRoleProjects(direction_id){
	const words=findDirection(direction_id)?.terms??[]; // 沿用技术词边界匹配。
	const score=(item)=>scoreText([item.title,item.meta,item.details].join(' '),words); // 相关性来自已有材料。
	return (first,second)=>score(second)-score(first); // 优先展示强相关项目，相同得分保持原顺序。
}

export function recommendRoleTemplate(title,classification){
	const exact=[['cpp',/c\+\+|\bcpp\b/i],['java',/\bjava\b/i],['go',/\bgolang\b|\bgo\s*(?:语言|开发|后端|工程师)/i]]; // 只在后端族内按明确的语言线索细分。
	const backend=['backend','infra','swe','other']; // 容许标题被识别为基础设施的语言岗位。
	if(backend.includes(classification)){
		const language=exact.filter(([,pattern])=>pattern.test(title)); // 同时要求多个语言时不强推单一技术栈。
		if(language.length===1) return language[0][0]; // 使用唯一匹配的语言模板。
		if(language.length>1) return null; // 由用户从完整目录选择。
	}
	if(classification==='llm'&&/\bagent\b|智能体/i.test(title)) return 'agent'; // 区分通用大模型与 Agent 岗位。
	const mapping={backend:'backend',infra:'infra',llm:'llm',algorithm:'algorithm',fullstack:'frontend',frontend:'frontend',test:'test',sre:'ops',security:'security'}; // 将岗位池分类对应到首期模板。
	return Object.hasOwn(mapping,classification)?mapping[classification]:null; // 不对未支持的方向猜测模板。
}
