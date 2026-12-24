// 将用户粘贴的面试题列表拆成可继续整理的题目文本。
const clean = (value) => String(value ?? '').trim();

export function splitInterviewQuestions(value) {
	const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
	const marker = /^\s*(?:(?:Q\s*\d+\s*[:：.、)）-]?|\d{1,3}\s*[.、)）]|[-*•])\s*)(.+)$/iu;
	const has_numbered_items = lines.some((line) => marker.test(line));
	const items = [];
	let current = [];
	const flush = () => {
		const question = clean(current.join('\n'));
		if (question) items.push(question);
		current = [];
	};
	for (const line of lines) {
		const matched = marker.exec(line);
		if (matched) {
			flush();
			current.push(clean(matched[1]));
			continue;
		}
		if (!clean(line)) {
			flush();
			continue;
		}
		if (!has_numbered_items) {
			flush();
			current.push(clean(line));
			flush();
			continue;
		}
		current.push(clean(line));
	}
	flush();
	return [...new Set(items)].slice(0, 100);
}
