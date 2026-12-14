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
