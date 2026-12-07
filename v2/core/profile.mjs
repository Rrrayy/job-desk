/**
 * core/profile.mjs —— 「我的事实库」。
 *
 * 为什么单独搞一个结构化的 profile，而不是每次把简历贴进 prompt：
 * 1. `match` 要算关键词覆盖，得有可遍历的技能列表，不能是散文；
 * 2. 简历改版时只改一处，打分和匹配同时生效；
 * 3. 这份东西是你的，不进仓库、不上传，只在本地 data/ 里。
 *
 * 它是**模板**，里面全是占位符 —— 项目自带的示例数据一律虚构，
 * 不放任何一家真实公司、任何一个真人的学校。
 */

export const PROFILE_TEMPLATE = {
  // 投出去的简历上必须有这些，否则 HR 没法联系你 —— 这不是可选项
  contact: {
    name: '【姓名】',
    email: '【you@example.com】',
    phone: '【手机号】',
    school: '【学校】',
    major: '【专业】',
    degree: '【本科 / 硕士】',
    graduation: '【毕业年月，例如 2028-06】',
    city: '【现居城市】',
    links: ['【GitHub / 博客，一行一个】'],
  },
  headline: '【换成你的方向，例如：C++ 后端 / 基础架构】',
  skills: ['【技能，一条一项：C++17 / epoll / RPC / PostgreSQL …】'],
  projects: [
    {
      name: '【项目名】',
      stack: ['【这个项目真正用到的技术】'],
      bullets: ['【一句话讲清：做了什么 + 多大规模 + 什么结果】'],
    },
  ],
  constraints: {
    graduationYear: 0,
    availableFrom: '【YYYY-MM】',
    months: 0,
    cities: ['【城市】'],
    note: '【比如：可异地、可远程、每周 5 天】',
  },
};

const template_value=/^【[^】]+】$/; // 兼容 CLI 模板以及旧档案中的自定义占位词。

function withoutPlaceholders(value){
	if(typeof value==='string') return template_value.test(value.trim())?'':value; // 清空占位文案，保留句子中的括号。
	if(Array.isArray(value)) return value.map(withoutPlaceholders).filter((item)=>item!==''); // 移除占位数组项。
	if(value&&typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,withoutPlaceholders(entry)])); // 保留原有结构和其他资料。
	return value; // 非文本数据保持原类型。
}

const contact_keys=Object.keys(PROFILE_TEMPLATE.contact); // 共用已有档案的联系方式结构。

export function editableProfile(profile){
	const source=withoutPlaceholders(profile??{}); // 既有用户资料可以直接继续编辑。
	const contact=Object.fromEntries(contact_keys.map((key)=>[key,source.contact?.[key]??(key==='links'?[]:'')])); // 只返回此编辑器管理的字段。
	contact.name=source.name||contact.name; // 兼容旧档案的顶层姓名。
	const projects=(source.projects??[]).flatMap((item,index)=>item?.name||item?.stack?.length||item?.bullets?.length?[{index,name:item.name??'',stack:item.stack??[],bullets:item.bullets??[]}]:[]); // 保留原项目位置，清除空占位项目。
	return {contact,headline:source.headline??'',skills:source.skills??[],projects}; // 默认空表单。
}

export function applyProfileEdits(previous,value){
	const text=(input,limit)=>{ // 服务端校验每个单项。
		if(typeof input!=='string'||input.length>limit) throw new Error('求职档案有字段超长或格式无效'); // 防止静默截断资料。
		return template_value.test(input.trim())?'':input.trim(); // 表单资料不混入模板占位。
	};
	const list=(input,limit)=>{ // 技能、链接和要点按有序文本数组保存。
		if(!Array.isArray(input)||input.length>100) throw new Error('每组资料最多填写 100 条'); // 限制单组输入量。
		return input.map((entry)=>text(entry,limit)).filter(Boolean); // 忽略空行并保留顺序。
	};
	if(!value?.contact||!Array.isArray(value.projects)||value.projects.length>50) throw new Error('请填写有效的求职档案，最多 50 个项目'); // 校验表单结构。
	const source=withoutPlaceholders(previous??{}); // 现有实习、奖项和其他 CLI 配置继续保留。
	const contact={...source.contact,...Object.fromEntries(contact_keys.map((key)=>[key,key==='links'?list(value.contact[key],500):text(value.contact[key],250)]))}; // 仅覆盖受管理的字段。
	const headline=text(value.headline,250); // 求职方向可为空。
	const skills=list(value.skills,150); // 每项技能单独保存。
	const projects=value.projects.map((item)=>{ // 逐项维护经历。
		const name=text(item?.name,250); // 项目名称用于简历条目。
		const stack=list(item?.stack,150); // 技术栈供现有匹配复用。
		const bullets=list(item?.bullets,2000); // 保留完整要点。
		if(!name&&(stack.length||bullets.length)) throw new Error('请给已填写内容的项目补上名称'); // 避免内容进入无名条目。
		return {...(Number.isInteger(item?.index)?source.projects?.[item.index]:null),name,stack,bullets}; // 保存既有项目的其他元数据。
	}).filter((item)=>item.name); // 空行不产生项目。
	const constraints={...source.constraints}; // 旧求职偏好继续保留。
	if(contact.graduation!==(source.contact?.graduation??'')){ // 用户修改毕业年月时同步岗位届别过滤。
		const date=contact.graduation.match(/^(20\d{2})-(0[1-9]|1[0-2])$/); // YYYY-MM 是表单指定格式。
		if(contact.graduation&&!date) throw new Error('毕业年月请填写为 YYYY-MM'); // 保留旧格式，只有新输入需要校验。
		constraints.graduationYear=date?Number(date[1]):0; // 清空日期时移除届别过滤。
		constraints.graduationMonth=date?Number(date[2]):0; // 招聘阶段使用实际月份。
	}
	return {...source,...(Object.hasOwn(source,'name')?{name:contact.name}:{}),contact,headline,skills,projects,constraints}; // 写回现有 CLI 与网页共用的数据结构。
}

/** 判断画像还是不是模板（用来在打分时提醒，而不是让人拿着假数据算分）。 */
export function isTemplate(profile) {
	if(typeof profile==='string') return template_value.test(profile.trim()); // 支持原有模板及用户自定义的占位词。
	return Boolean(profile&&typeof profile==='object'&&Object.values(profile).some(isTemplate)); // 逐字段检查数组与对象。
}

/**
 * 联系方式是否填全。
 *
 * 邮箱和手机至少要有一个 —— 没有它，简历生成得再漂亮也是废纸。
 * 学校和毕业年月在筛简历时经常是硬门槛，所以也一起算进「填全」。
 *
 * @param {object} profile
 * @returns {{ ok: boolean, missing: string[] }}
 */
export function checkContact(profile) {
  const c = profile?.contact ?? {};
  /** 填了 = 非空且不是模板占位符。 */
  const filled = (value) => {
    const text = String(value ?? '').trim();
    return text.length > 0 && !text.includes('【');
  };

  const missing = [];
  if (!filled(c.name)) missing.push('姓名');
  if (!filled(c.email) && !filled(c.phone)) missing.push('邮箱或手机');
  if (!filled(c.school)) missing.push('学校');
  if (!filled(c.graduation)) missing.push('毕业年月');

  return { ok: missing.length === 0, missing };
}

/** 把画像压成一段给模型看的口语化描述。 */
export function profileToText(profile) {
  if (!profile) return '';
  const lines = [];
  const c = profile.contact ?? {};
  const head = [c.name, c.school, c.major, c.degree, c.graduation ? `${c.graduation} 毕业` : ''].filter(Boolean).join(' · ');
  if (head) lines.push(`背景：${head}`);
  if (profile.headline) lines.push(`方向：${profile.headline}`);
  if (profile.skills?.length) lines.push(`技能：${profile.skills.join('、')}`);
  for (const project of profile.projects ?? []) {
    const title = `项目：${project.name}${project.stack?.length ? `（${project.stack.join(' / ')}）` : ''}`;
    lines.push(title);
    for (const bullet of project.bullets ?? []) lines.push(`  · ${bullet}`);
  }
  const k = profile.constraints ?? {};
  const limits = [
    k.graduationYear ? `${k.graduationYear} 届` : '',
    k.availableFrom ? `${k.availableFrom} 起可实习` : '',
    k.months ? `${k.months} 个月` : '',
    k.cities?.length ? `城市：${k.cities.join('、')}` : '',
    k.note ?? '',
  ].filter(Boolean);
  if (limits.length) lines.push(`约束：${limits.join('；')}`);
  return lines.join('\n');
}
