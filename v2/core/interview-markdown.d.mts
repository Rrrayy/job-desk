export interface StudyMarkdownCard {
	question: string;
	answer: string;
	explanation?: string;
	followUps?: string[];
	pitfalls?: string;
	example?: string;
	category?: string;
	tags?: string[];
	source?: string;
}

export function exportStudyMarkdown(cards?: StudyMarkdownCard[]): string;
