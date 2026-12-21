import type { ReportTaskSnapshot } from "@/modules/task/task.types";
import { kindOfFile } from "./report.attachments";
import type {
	ReportAttachment,
	ReportContentSnapshot,
	ReportEventKind,
	ReportKpi,
	ReportLocation,
	ReportRow,
} from "./report.model";

/** @info - Mirrors `ReportDraft` in the frontend's src/data/reports.ts. Ids are strings. */
export interface ReportDraftDto {
	id: string;
	periodId: string;
	authorMembershipId: string;
	accomplishments: string;
	challenges: string;
	plans: string;
	kpis: ReportKpi[];
	attachments: (ReportAttachment & { uploaded: boolean })[];
	taggedMembershipIds: string[];
	location: ReportLocation | null;
	submissionStatus: "draft" | "submitted" | "late";
	reviewStatus: "pending" | "approved" | "rejected";
	updatedAt: string;
}

export interface RevisionContentDto {
	accomplishments: string;
	challenges: string;
	plans: string;
	kpis: ReportKpi[];
	attachments: (ReportAttachment & { uploaded: boolean })[];
	taggedMembershipIds: string[];
	location: ReportLocation | null;
}

/** @info - Mirrors `Report`. `comments` is always [] until the review slice. */
export interface ReportDto extends ReportDraftDto {
	/** @info - The period's name ("Week of 30 November"), so a list can say which period without a second call. */
	periodLabel: string;
	submittedAt: string;
	firstSeenAt: string | null;
	windowStartedAt: string | null;
	editWindowMinutes: number;
	revisions: { at: string; previous: RevisionContentDto }[];
	events: { kind: ReportEventKind; at: string; actorMembershipId: string }[];
	comments: [];
	/** @info - What the author held when they submitted. Empty for older reports. */
	tasks: ReportTaskSnapshot[];
}

/* @info - `uploaded` is true once the file has a bucket key. The key is only ever used with a signed download. */
const attachmentsDto = (list: ReportAttachment[]) =>
	list.map((a) => ({
		name: a.name,
		size: a.size,
		type: a.type,
		kind: a.kind ?? kindOfFile(a.name),
		...(a.meta && { meta: a.meta }),
		...(a.key && { key: a.key }),
		uploaded: Boolean(a.key),
	}));

export const toContentDto = (c: ReportContentSnapshot): RevisionContentDto => ({
	accomplishments: c.accomplishments,
	challenges: c.challenges,
	plans: c.plans,
	kpis: c.kpis,
	attachments: attachmentsDto(c.attachments),
	taggedMembershipIds: c.taggedMembershipIds.map(String),
	location: c.location,
});

export const toDraftDto = (r: ReportRow): ReportDraftDto => ({
	id: String(r.id),
	periodId: String(r.periodId),
	authorMembershipId: String(r.authorMembershipId),
	...toContentDto(r),
	submissionStatus: r.submissionStatus,
	reviewStatus: r.reviewStatus,
	updatedAt: r.updatedAt.toISOString(),
});

export const toReportDto = (
	r: ReportRow,
	revisions: { createdAt: Date; previous: ReportContentSnapshot }[],
	events: {
		kind: ReportEventKind;
		createdAt: Date;
		actorMembershipId: number;
	}[],
	periodLabel: string,
): ReportDto => ({
	...toDraftDto(r),
	periodLabel,
	submittedAt: (r.submittedAt as Date).toISOString(),
	firstSeenAt: r.firstSeenAt?.toISOString() ?? null,
	windowStartedAt: r.windowStartedAt?.toISOString() ?? null,
	editWindowMinutes: r.editWindowMinutes,
	revisions: revisions.map((v) => ({
		at: v.createdAt.toISOString(),
		previous: toContentDto(v.previous),
	})),
	events: events.map((e) => ({
		kind: e.kind,
		at: e.createdAt.toISOString(),
		actorMembershipId: String(e.actorMembershipId),
	})),
	comments: [],
	tasks: r.tasksSnapshot ?? [],
});

export const snapshotOf = (r: ReportRow): ReportContentSnapshot => ({
	accomplishments: r.accomplishments,
	challenges: r.challenges,
	plans: r.plans,
	kpis: r.kpis,
	attachments: r.attachments,
	taggedMembershipIds: r.taggedMembershipIds,
	location: r.location ?? null,
});

export interface ReviewReportDto {
	id: string;
	authorMembershipId: string;
	authorName: string;
	space: string | null;
	spaceId: string | null;
	periodId: string;
	periodLabel: string;
	submissionStatus: "submitted" | "late";
	reviewStatus: "pending" | "approved" | "rejected";
	submittedAt: string;
}

/** @info - One row of the review list (D5). The author joins are already on the row. */
export const toReviewDto = (row: {
	report: ReportRow;
	firstName: string;
	lastName: string;
	spaceName: string | null;
	spaceId: number | null;
	periodLabel: string;
}): ReviewReportDto => ({
	id: String(row.report.id),
	authorMembershipId: String(row.report.authorMembershipId),
	authorName: `${row.firstName} ${row.lastName}`.trim(),
	space: row.spaceName,
	spaceId: row.spaceId === null ? null : String(row.spaceId),
	periodId: String(row.report.periodId),
	periodLabel: row.periodLabel,
	submissionStatus:
		row.report.submissionStatus === "late" ? "late" : "submitted",
	reviewStatus: row.report.reviewStatus,
	submittedAt: (row.report.submittedAt as Date).toISOString(),
});
