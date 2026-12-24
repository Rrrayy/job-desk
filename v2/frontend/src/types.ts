export interface FunnelStats {
	counts: Record<string, number>;
	total: number;
	applied: number;
	interviewed: number;
	offered: number;
	interviewRate: number;
}

export interface ApplicationRecord {
	id: string;
	company: string;
	title: string;
	city?: string;
	salary?: string;
	url?: string;
	sourceId?: string;
	status: string;
	restoreStatus?: string;
	stageVersion?: number;
	undoStage?: string;
	correctionStages?: string[];
	appliedAt?: string;
	lastEventAt?: string;
	due?: string;
	rounds?: number;
	notes?: Array<{ at: string; text: string }>;
	resumeSnapshots?: Array<{ id: string; title: string; at: string }>;
}

export interface ApplicationHistoryEvent {
	at: string;
	type: string;
	to?: string;
	text?: string;
	dueAt?: string;
}

export interface ApplicationState {
	deletedApplications?: Array<Pick<ApplicationRecord, 'id' | 'company' | 'title' | 'status' | 'stageVersion'> & { deletedAt: string }>;
	apps: ApplicationRecord[];
	history: Record<string, ApplicationHistoryEvent[]>;
	funnel: FunnelStats;
	invariants: string[];
	states: string[];
	labels: Record<string, string>;
	edges: Record<string, string[]>;
}

export interface InterviewQuestion {
	id: string;
	question: string;
	questionType: string;
	category: string;
	algorithmCategory: string;
	algorithmCategories?: string[];
	answer: string;
	followUps: string[];
	studyCardId: string;
	rating: string;
	reviewId: string;
	reviewedRating: string;
}

export interface InterviewSession {
	id: string;
	appId: string;
	company: string;
	title: string;
	stage: string;
	status: 'planned' | 'completed' | 'cancelled';
	scheduledDate: string;
	time: string;
	format: string;
	result: string;
	summary: string;
	questions: InterviewQuestion[];
	todoId: string;
	createdAt: string;
	updatedAt: string;
}

export interface StudyCard {
	id: string;
	question: string;
	answer: string;
	explanation: string;
	followUps: string[];
	pitfalls: string;
	example: string;
	category: string;
	tags: string[];
	source: string;
	difficulty: string;
	categories: string[];
	companies: string[];
	reviewCount: number;
	lapses: number;
	intervalDays: number;
	dueDate: string;
	reviews: Array<{ id: string; at: string; rating: string; intervalDays: number; sessionId?: string; questionId?: string; source?: string }>;
	createdAt: string;
	updatedAt: string;
	archivedAt?: string;
}

export interface InterviewState {
	sessions: InterviewSession[];
	archivedSessions: InterviewSession[];
	cards: StudyCard[];
	archivedCards: StudyCard[];
}
