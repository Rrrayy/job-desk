export function exportStudyMarkdown(cards = []) {
	return cards.map((card) => [
		`## ${card.question}`,
		'',
		'**回答重点**',
		card.answer,
		card.explanation ? `\n**详细解释**\n${card.explanation}` : '',
		card.followUps?.length ? `\n**追问**\n${card.followUps.map((item) => `- ${item}`).join('\n')}` : '',
		card.pitfalls ? `\n**易错点**\n${card.pitfalls}` : '',
		card.example ? `\n**个人例子**\n${card.example}` : '',
		`\n**分类**\n${(card.categories?.length?card.categories:[card.category||'技术基础']).join(', ')}`,
		card.companies?.length?`\n**公司**\n${card.companies.join(', ')}`:'',
		card.tags?.length ? `\n**标签**\n${card.tags.join(', ')}` : '',
		card.source ? `\n**来源**\n${card.source}` : '',
	].filter(Boolean).join('\n')).join('\n\n---\n\n');
}
