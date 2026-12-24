import { newId } from '../store/log.mjs';
import { isCalendarDate, shiftDay } from './todo.mjs';
export { exportStudyMarkdown } from './interview-markdown.mjs';

export const INTERVIEW_STAGES = {
	written_test: '笔试 / 测评',
	ai_interview: 'AI 面',
	first_round: '一面',
	second_round: '二面',
	third_round: '三面',
	hr_round: 'HR 面',
	other: '其他',
};

export const STUDY_RATINGS = ['again', 'hard', 'good'];

export const INTERVIEW_QUESTION_TYPES = ['算法题', '专业知识', '项目深挖', '系统设计', '岗位实操', '行为面试', 'HR / 沟通', '其他'];

export const ALGORITHM_CATEGORIES = ['数组与字符串', '双指针与滑动窗口', '哈希表', '链表', '栈与队列', '二叉树与递归', '堆与优先队列', '图与搜索', '二分查找', '回溯', '贪心', '动态规划', '排序', '位运算', '数学与概率', '数据结构设计', '并发编程题', '其他算法题'];

export const INTERVIEW_RATING_TO_REVIEW = { good: 'good', partial: 'hard', missed: 'again' };

function clean_text(value, limit) {
	return String(value ?? '').trim().slice(0, limit);
}

function split_lines(value, limit, item_limit = 20) {
	if (Array.isArray(value)) return value.map((item) => clean_text(item, limit)).filter(Boolean).slice(0, item_limit);
	return String(value ?? '').split(/\r?\n/).map((item) => clean_text(item, limit)).filter(Boolean).slice(0, item_limit);
}

export function normalizeStudyQuestion(value) {
	return String(value ?? '').normalize('NFKC').toLocaleLowerCase()
		.replace(/`([^`]*)`/gu, '$1')
		.replace(/\*\*(.*?)\*\*/gu, '$1')
		.replace(/\*([^*]+)\*/gu, '$1')
		.replace(/\s/gu, '')
		.replace(/[，。！？、；：,.?!;:'"“”‘’（）()[\]{}《》<>]/gu, '');
}

export function parseInterviewSession(input, applications = [], { allow_missing_application = false } = {}) {
	const app_id = clean_text(input?.appId, 160);
	const application = app_id ? applications.find((item) => item.id === app_id) : null;
	if (app_id && !application && !allow_missing_application) return { error: '关联的投递记录不存在或已删除' };
	const company = clean_text(application?.company ?? input?.company, 160);
	const title = clean_text(application?.title ?? input?.title, 160);
	if (!company || !title) return { error: '公司和岗位不能为空' };
	const stage = clean_text(input?.stage, 40);
	if (!Object.hasOwn(INTERVIEW_STAGES, stage)) return { error: '请选择有效的面试阶段' };
	const status = clean_text(input?.status || 'planned', 20);
	if (!['planned', 'completed', 'cancelled'].includes(status)) return { error: '面试记录状态无效' };
	const scheduled_date = clean_text(input?.scheduledDate, 10);
	if (scheduled_date && !isCalendarDate(scheduled_date)) return { error: '面试日期必须是有效的 YYYY-MM-DD 日期' };
	const time = clean_text(input?.time, 5);
	if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: '面试时间请使用 24 小时制 HH:MM' };
	const questions = Array.isArray(input?.questions) ? input.questions : [];
	if (questions.length > 100) return { error: '单轮面试最多记录 100 个问题' };
	const question_ids = new Set();
	const normalized_questions = [];
	for (const item of questions) {
		const question = clean_text(item?.question, 2000);
		if (!question) continue;
		const id = clean_text(item?.id, 120) || newId('iq');
		if (question_ids.has(id)) return { error: '面试问题编号重复，请刷新后重试' };
		question_ids.add(id);
		const question_type=INTERVIEW_QUESTION_TYPES.includes(clean_text(item?.questionType,40))?clean_text(item?.questionType,40):'其他';
		const algorithm_categories=question_type==='算法题'?[...new Set([...(Array.isArray(item?.algorithmCategories)?item.algorithmCategories:[]),item?.algorithmCategory].map((value)=>clean_text(value,100)).filter((value)=>ALGORITHM_CATEGORIES.includes(value)))]:[];
		normalized_questions.push({
			id,
			question,
			questionType:question_type,
			category:question_type==='算法题'?'算法题':clean_text(item?.category,100)||'未分类',
			algorithmCategory:algorithm_categories[0]??'',
			algorithmCategories:algorithm_categories,
			answer: clean_text(item?.answer, 6000),
			followUps: split_lines(item?.followUps, 1000, 30),
			studyCardId: clean_text(item?.studyCardId, 120),
			rating: ['good', 'partial', 'missed'].includes(item?.rating) ? item.rating : '',
			reviewId: clean_text(item?.reviewId, 120),
			reviewedRating: ['good', 'partial', 'missed'].includes(item?.reviewedRating) ? item.reviewedRating : '',
		});
	}
	return {
		session: {
			appId: app_id,
			company,
			title,
			stage,
			status,
			scheduledDate: scheduled_date,
			time,
			format: clean_text(input?.format, 80),
			result: clean_text(input?.result, 80),
			summary: clean_text(input?.summary, 12000),
			questions: normalized_questions,
			todoId: clean_text(input?.todoId, 120),
		},
	};
}

export function parseStudyCard(input, { allow_missing_answer = false } = {}) {
	const question = clean_text(input?.question, 2000);
	const answer = clean_text(input?.answer, 12000);
	if (!question) return { error: '题目不能为空' };
	if (!answer && !allow_missing_answer) return { error: '请补充回答重点，方便之后复习' };
	const tags = split_lines(input?.tags, 60, 30).flatMap((tag) => tag.split(/[,，]/).map((item) => clean_text(item, 60))).filter(Boolean).slice(0, 30);
	const category_values=Array.isArray(input?.categories)&&input.categories.length?input.categories:String(input?.category??'').split(/[,，\n]/); // 有多分类时以其为准，避免旧兼容字段把已删除分类加回来。
	const categories=[...new Set(category_values.map((value)=>clean_text(value,100)).filter((value)=>value&&value!=='未分类'))].slice(0,20); // 统一清理并去重分类名称。
	const companies=[...new Set((Array.isArray(input?.companies)?input.companies:[]).map((value)=>clean_text(value,160)).filter(Boolean))].slice(0,20); // 公司关系独立保存，不混入标签。
	return {
		card: {
			question,
			answer,
			explanation: clean_text(input?.explanation, 24000),
			followUps: split_lines(input?.followUps, 1000, 30),
			pitfalls: clean_text(input?.pitfalls, 6000),
			example: clean_text(input?.example, 6000),
			category: categories[0]??(clean_text(input?.category,100)||'技术基础'),
			categories: categories.length?categories:[clean_text(input?.category,100)||'技术基础'],
			companies,
			tags,
			source: clean_text(input?.source, 1000),
			difficulty: ['基础', '进阶', '深入'].includes(input?.difficulty) ? input.difficulty : '进阶',
		},
	};
}

export function parseStudyMarkdown(markdown) {
	const source = String(markdown ?? '');
	if (!source.trim()) return { error: '导入文件是空的' };
	if (Buffer.byteLength(source, 'utf8') > 180 * 1024) return { error: 'Markdown 文件不能超过 180 KB' };
	const cards = []; // 逐行识别标题层级和题目内容。
	const parent_categories = new Map(); // 分类标题按 Markdown 层级继承。
	const fields = new Map([
		['回答重点', 'answer'], ['答案', 'answer'], ['详细解释', 'explanation'], ['追问', 'followUps'],
		['易错点', 'pitfalls'], ['个人例子', 'example'], ['分类', 'category'], ['公司', 'companies'], ['标签', 'tags'], ['来源', 'source'],
	]);
	let current_card = null; // 当前正在读取的题目。
	let active_field = ''; // 粗体字段或追问列表的归属。
	let fenced_code = false; // 保留答案中的多行代码。
	let numbered_question_section = false; // 只在题库章节或编号题目清单中识别普通编号题。
	const append_value = (card, field, value) => { // 统一收集文本和列表字段。
		if (!value) return;
		if (field === 'followUps' || field === 'tags') card[field].push(value);
		else if(field==='companies') card.companies.push(...value.split(/[,，]/).map((item)=>item.trim()).filter(Boolean));
		else if (field === 'category') {card[field] = value.split(/[,，]/)[0].trim();card.categories=value.split(/[,，]/).map((item)=>item.trim()).filter(Boolean);}
		else card[field] = `${card[field] ? `${card[field]}\n` : ''}${value}`;
	};
	const add_heading_card = (heading, category, source_line) => { // 新格式和旧格式共用题卡结构。
		const question = heading.text.replace(/^(?:Q\s*\d+\s*[:：.、-]?|\d+\s*[.、）)]\s*)/i, '').replace(/^\*\*(.+?)\*\*(.*)$/, '$1$2').trim();
		if (!question) return false;
		const card_categories=(category||'技术基础').split(/[,，]/).map((item)=>item.trim()).filter(Boolean); // 标题分类允许一次导入多个方向。
		current_card = { question, sourceLine: source_line, duplicateLines: [], answer: '', explanation: '', followUps: [], pitfalls: '', example: '', category: card_categories[0]??'技术基础', categories:card_categories,companies:[],tags: [], source: '', difficulty: '进阶' };
		cards.push(current_card);
		active_field = '';
		fenced_code = false;
		return true;
	};
	const is_section_heading = (text) => /^(?:P\d+(?:\s|[·.：:]|$)|补充(?:题目)?(?:\s|[·（(：:]|$)|附录(?:\s|$)|目录(?:\s|$)|说明(?:\s|$)|验收(?:\s|$)|题库(?:\s|$)|明确不看|\d+\s*天怎么用|优先级标准)/i.test(text.trim());
	const is_container_heading = (_level,text) => /^[一二三四五六七八九十]+[、.]/.test(text.trim());
	const is_subsection_heading = (level,text) => level>=2&&/^\d+(?:\.\d+)+\s/.test(text.trim());
	const is_question_heading = (level, text) => !is_section_heading(text)&&!is_container_heading(level,text)&&!is_subsection_heading(level,text)&&(/^(?:Q\s*\d+\s*[:：.、-]?|\d+\s*[.、）)]\s*)\S/i.test(text) || level === 2);
	const section_category = (text) => {
		const day = text.match(/^Day\s*\d+\s*[·•:：-]\s*(.+)$/i)?.[1];
		const category = (day ?? text).replace(/[（(]\s*\d+\s*题[）)]\s*$/, '').trim();
		return is_section_heading(category) || /^[一二三四五六七八九十]+[、.]/.test(category) || /^Day\s*\d+(?:\s|$)/i.test(category) || /面试必背清单/.test(category) ? '' : category;
	};
	const source_lines=source.split(/\r?\n/); // 允许识别紧跟在章节标题下的 checkbox 题单。
	for (const [line_index, raw_line] of source_lines.entries()) {
		const line = raw_line.trim();
		if (/^(?:```|~~~)/.test(line)) {
			if (current_card) append_value(current_card, active_field || 'answer', raw_line);
			fenced_code = !fenced_code;
			continue;
		}
		if (fenced_code) {
			if (current_card) append_value(current_card, active_field || 'answer', raw_line);
			continue;
		}
		const heading_match = line.match(/^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/);
		if (heading_match) {
			const level = heading_match[1].length;
			const text = heading_match[2].trim();
			const next_content=source_lines.slice(line_index+1).find((candidate)=>candidate.trim())?.trim()??''; // 空行不打断章节标题与清单题的关系。
			const checklist_category=level>=2&&/^[-*+]\s+\[[ xX]\]\s+/.test(next_content); // 标题后直接列题时把标题当分类。
			const field = fields.get(text.replace(/^\*\*(.+)\*\*$/, '$1').trim());
			if (field && current_card) { active_field = field; continue; }
			if (!checklist_category&&is_question_heading(level, text)) {
				numbered_question_section = false;
				let category = '';
				for (let parent_level = level - 1; parent_level > 0; parent_level -= 1) category ||= parent_categories.get(parent_level) ?? '';
				add_heading_card({ level, text }, category, line_index + 1);
				if (cards.length > 1000) return { error: '单次最多导入 1000 道题目，请拆分文件后重试' };
				continue;
			}
			current_card = null;
			active_field = '';
			fenced_code = false;
			for (const parent_level of [...parent_categories.keys()]) if (parent_level >= level) parent_categories.delete(parent_level);
			const category = section_category(text);
			if (is_section_heading(text)) numbered_question_section = true;
			else if (level === 1) numbered_question_section = false;
			if (category) parent_categories.set(level, category);
			continue;
		}
		const numbered_question = line.match(/^\s{0,3}(\d{1,3})[.、)]\s+(.+)$/);
		const numbered_text = numbered_question?.[2].replace(/^\*\*(.+?)\*\*(.*)$/, '$1$2').trim() ?? '';
		const likely_question = /[?？]|(?:什么|为什么|怎么|如何|哪些|哪种|区别|对比|vs\b|原理|机制|流程|场景|优缺点|各做什么|各看什么|到底)/iu.test(numbered_text);
		const is_numbered_question = numbered_question && (!current_card || numbered_question_section && ((!current_card.answer && active_field !== 'answer') || likely_question));
		if (is_numbered_question) {
			numbered_question_section = true;
			const question_text = numbered_text;
			let category = '';
			for (let parent_level = 6; parent_level > 0; parent_level -= 1) category ||= parent_categories.get(parent_level) ?? '';
			add_heading_card({ text: question_text }, category, line_index + 1);
			if (cards.length > 1000) return { error: '单次最多导入 1000 道题目，请拆分文件后重试' };
			continue;
		}
		const category_heading = line.match(/^\*\*([^*]{1,100})\*\*$/);
		if (category_heading && !fields.has(category_heading[1].trim())) {
			const category = category_heading[1].replace(/[（(]\s*\d+\s*[题道]?\s*[）)]\s*$/, '').trim();
			if (category && !is_section_heading(category)) {
				parent_categories.set(6, category);
				numbered_question_section = true;
			}
			current_card = null;
			active_field = '';
			continue;
		}
		const checklist_question=line.match(/^[-*+]\s+\[([ xX])\]\s+(.+)$/); // 支持 AI 与 Markdown 常用的待办清单题库格式。
		if(checklist_question){
			const question=checklist_question[2].trim(); // 保留题目原文，不把勾选状态混进题干。
			let category=''; // 优先使用最近的章节分类。
			for(let parent_level=6;parent_level>0;parent_level-=1) category||=parent_categories.get(parent_level)??'';
			add_heading_card({text:question},category,line_index+1); // 每条清单题独立进入预览。
			if(cards.length>1000) return {error:'单次最多导入 1000 道题目，请拆分文件后重试'};
			continue;
		}
		if (!current_card || !line || /^---+$/.test(line)) continue;
		const bold_field = line.match(/^\*\*([^*]+)\*\*\s*(.*)$/);
		if (bold_field) {
			active_field = fields.get(bold_field[1].trim()) ?? '';
			if (active_field && bold_field[2].trim()) append_value(current_card, active_field, bold_field[2].trim());
			continue;
		}
		const bullet = line.match(/^[-*+]\s+(.*)$/);
		const item = (bullet?.[1] ?? line).trim();
		const follow_up = item.match(/^(?:追问|追问链)\s*[:：]\s*(.*)$/);
		if (follow_up) { append_value(current_card, 'followUps', follow_up[1] || item); continue; }
		if (active_field) append_value(current_card, active_field, item);
		else if (!bullet) append_value(current_card, 'answer', item);
	}
	if (!cards.length) return { error: '没有识别到题目，请使用「## 问题」或「#### 1. 问题」格式' };
	for (const item of cards) {
		const field_warnings=[];
		if(item.question.length>2000) field_warnings.push('题目超过 2000 字');
		if(item.answer.length>12000) field_warnings.push('回答重点超过 12000 字');
		if(item.explanation.length>24000) field_warnings.push('详细解释超过 24000 字');
		if(item.pitfalls.length>6000) field_warnings.push('易错点超过 6000 字');
		if(item.example.length>6000) field_warnings.push('个人例子超过 6000 字');
		if(item.category.length>100) field_warnings.push('知识方向超过 100 字');
		if(item.followUps.length>30) field_warnings.push('追问超过 30 条');
		if(item.followUps.some((follow_up)=>follow_up.length>1000)) field_warnings.push('追问超过 1000 字');
		if(item.tags.length>30||item.tags.some((tag)=>tag.length>60)) field_warnings.push('标签超过 30 个或单个标签超过 60 字');
		if(item.source.length>1000) field_warnings.push('资料来源超过 1000 字');
		const parsed = parseStudyCard(item, { allow_missing_answer: true });
		if (parsed.error) return { error: `「${item.question.slice(0, 80)}」${parsed.error}` };
		Object.assign(item, parsed.card);
		item.fieldWarnings=field_warnings;
	}
	const normalized_questions = new Map();
	const duplicates = [];
	for (const card of cards) {
		const normalized = normalizeStudyQuestion(card.question);
		const original = normalized_questions.get(normalized);
		if (!original) {
			normalized_questions.set(normalized, card);
			continue;
		}
		duplicates.push(card.question);
		if (card.sourceLine) original.duplicateLines.push(card.sourceLine);
		original.fieldWarnings=[...new Set([...(original.fieldWarnings??[]),...(card.fieldWarnings??[])])];
		original.categories=[...new Set([...(original.categories??[original.category]),...(card.categories??[card.category])])];
		original.companies=[...new Set([...(original.companies??[]),...(card.companies??[])])];
		for (const field of ['answer', 'explanation', 'pitfalls', 'example', 'source']) if (!original[field] && card[field]) original[field] = card[field];
		original.followUps = [...new Set([...original.followUps, ...card.followUps])].slice(0, 30);
		original.tags = [...new Set([...original.tags, ...card.tags])].slice(0, 30);
	}
	return { cards: [...normalized_questions.values()], duplicates, totalCount: cards.length };
}

export function reviewInterval(rating, previous_interval = 0) {
	if (!STUDY_RATINGS.includes(rating)) throw new Error('复习评价无效');
	if (rating === 'again') return 1;
	if (rating === 'hard') return Math.min(90, previous_interval ? Math.max(2, Math.round(previous_interval * 1.5)) : 2);
	return Math.min(180, previous_interval ? Math.max(previous_interval + 1, Math.round(previous_interval * 2.2)) : 4);
}

export function foldInterview(events, applications = [], today = new Date()) {
	const sessions = new Map();
	const cards = new Map();
	const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
	for (const event of events ?? []) {
		if (event.type === 'interviewSession') {
			const parsed = parseInterviewSession(event.data, applications, { allow_missing_application: true });
			if (!event.sessionId || parsed.error || sessions.has(event.sessionId)) continue;
			sessions.set(event.sessionId, { id: event.sessionId, ...parsed.session, createdAt: event.at, updatedAt: event.at });
			continue;
		}
		if (event.type === 'interviewSessionEdit') {
			const current = sessions.get(event.sessionId);
			const parsed = parseInterviewSession(event.data, applications, { allow_missing_application: true });
			if (!current || current.archivedAt || parsed.error) continue;
			sessions.set(event.sessionId, { ...current, ...parsed.session, updatedAt: event.at });
			continue;
		}
		if (event.type === 'interviewSessionArchive') {
			const current = sessions.get(event.sessionId);
			if (current && !current.archivedAt) current.archivedAt = event.at;
			continue;
		}
		if (event.type === 'interviewSessionRestore') {
			const current = sessions.get(event.sessionId);
			if (current?.archivedAt) {
				current.archivedAt = '';
				current.updatedAt = event.at;
			}
			continue;
		}
		if (event.type === 'studyCard') {
			const parsed = parseStudyCard(event.data, { allow_missing_answer: true }); // 面经题可先入库，答案留待复习补充。
			if (!event.cardId || parsed.error || cards.has(event.cardId)) continue;
			cards.set(event.cardId, {
				id: event.cardId,
				...parsed.card,
				createdAt: event.at,
				updatedAt: event.at,
				reviewCount: 0,
				lapses: 0,
				intervalDays: 0,
				dueDate: day,
				reviews: [],
			});
			continue;
		}
		if (event.type === 'studyCardImport') {
			for (const item of event.cards ?? []) {
				const parsed = parseStudyCard(item, { allow_missing_answer: true });
				if (!item?.id || parsed.error || cards.has(item.id)) continue;
				cards.set(item.id, {
					id: item.id,
					...parsed.card,
					createdAt: event.at,
					updatedAt: event.at,
					reviewCount: 0,
					lapses: 0,
					intervalDays: 0,
					dueDate: day,
					reviews: [],
				});
			}
			continue;
		}
		if(event.type==='studyCardMetadataEdit'){
			const current=cards.get(event.cardId); // 分类维护允许更新归档题卡的分类关系。
			const parsed=parseStudyCard(event.data,{allow_missing_answer:true});
			if(!current||parsed.error) continue;
			cards.set(event.cardId,{...current,...parsed.card,updatedAt:event.at});
			continue;
		}
		if (event.type === 'studyCardEdit') {
			const current = cards.get(event.cardId);
			const parsed = parseStudyCard(event.data);
			if (!current || current.archivedAt || parsed.error) continue;
			cards.set(event.cardId, { ...current, ...parsed.card, updatedAt: event.at });
			continue;
		}
		if (event.type === 'studyCardArchive') {
			const current = cards.get(event.cardId);
			if (current && !current.archivedAt) current.archivedAt = event.at;
			continue;
		}
		if (event.type === 'studyCardRestore') {
			const current = cards.get(event.cardId);
			if (current?.archivedAt) {
				current.archivedAt = '';
				current.updatedAt = event.at;
			}
			continue;
		}
		if (event.type === 'studyReview') {
			const current = cards.get(event.cardId);
			if (!current || current.archivedAt || current.reviews.some((review) => review.id === event.reviewId)) continue;
			const interval_days = reviewInterval(event.rating, current.intervalDays);
			current.reviewCount += 1;
			if (event.rating === 'again') current.lapses += 1;
			current.intervalDays = interval_days;
			const review_date = new Date(event.at);
			const review_day = Number.isNaN(review_date.getTime()) ? day : `${review_date.getFullYear()}-${String(review_date.getMonth() + 1).padStart(2, '0')}-${String(review_date.getDate()).padStart(2, '0')}`;
			current.dueDate = shiftDay(review_day, interval_days);
			current.updatedAt = event.at;
			current.reviews.push({ id: event.reviewId, at: event.at, rating: event.rating, intervalDays: interval_days, ...(event.sessionId?{sessionId:event.sessionId}:{}), ...(event.questionId?{questionId:event.questionId}:{}), ...(event.source?{source:clean_text(event.source,500)}:{}) });
			current.reviews = current.reviews.slice(-20);
		}
	}
	const linked_categories=new Map(); // 收集面经为题库中旧的未分类题卡提供的可信分类。
	for(const session of sessions.values()){
		for(const question of session.questions){
			if(!question.studyCardId) continue; // 未关联题卡的面经问题不影响复习分类。
			const card=cards.get(question.studyCardId); // 仅处理仍存在的关联题卡。
			if(!card||card.archivedAt) continue; // 归档题卡保留原关联但不进入当前浏览视图。
			card.companies=[...new Set([...(card.companies??[]),session.company])]; // 历史面经可为旧题卡补上明确的公司关系。
			if(card.category!=='未分类') continue; // 保留用户已设置的题库分类。
			const directions=question.questionType==='算法题'?(question.algorithmCategories??[]).filter(Boolean):[question.category].filter((category)=>category&&category!=='未分类'); // 算法题使用算法方向，其他题型使用知识方向。
			if(!directions.length) continue; // 没有明确方向时继续显示未分类。
			const current=linked_categories.get(card.id)??{primary:new Set(),tags:new Set()}; // 同一题卡可能被多轮面试复用。
			current.primary.add(directions[0]); // 多方向算法题以第一个方向作为题库主分类。
			for(const direction of directions) current.tags.add(direction); // 其余算法方向继续保留为题卡标签。
			linked_categories.set(card.id,current); // 等处理完关联面经后再判断分类是否冲突。
		}
	}
	for(const [card_id,directions] of linked_categories){
		if(directions.primary.size!==1) continue; // 多轮面经给出冲突方向时不擅自猜分类。
		const card=cards.get(card_id); // 获取待补全分类的题卡。
		card.category=[...directions.primary][0]; // 用唯一且明确的面经方向补全旧题卡。
		card.categories=[...new Set([...(card.categories??[]).filter((category)=>category!=='未分类'),card.category])]; // 旧题卡升级为兼容多分类字段。
		card.tags=[...new Set([...card.tags,...directions.tags])].slice(0,30); // 算法题多个方向继续保存在标签中。
	}
	return {
		sessions: [...sessions.values()].filter((session) => !session.archivedAt).sort((left, right) => `${left.scheduledDate || '9999'} ${left.time || '99:99'}`.localeCompare(`${right.scheduledDate || '9999'} ${right.time || '99:99'}`)),
		archivedSessions: [...sessions.values()].filter((session) => session.archivedAt),
		cards: [...cards.values()].filter((card) => !card.archivedAt).sort((left, right) => left.dueDate.localeCompare(right.dueDate)),
		archivedCards: [...cards.values()].filter((card) => card.archivedAt),
	};
}
