import { and, asc, eq, gt, gte, isNotNull, isNull, lt } from "drizzle-orm";
import { getReader } from "@/db/postgres.db";
import { attendanceRecords } from "@/modules/attendance/attendance.model";
import { audit_logs } from "@/modules/audit/audit-log.model";
import { memberships } from "@/modules/membership/membership.model";
import { reports } from "@/modules/report/report.model";
import { htmlToText } from "@/modules/report/report-sanitizer";
import { reportingPeriods } from "@/modules/schedule/schedule.model";
import { spaces } from "@/modules/space/space.model";
import { users } from "@/modules/user/user.model";
import { toCsv } from "./export.csv";

export const MAX_BYTES = 25 * 1024 * 1024;
const PAGE = 500;

export class ExportTooLarge extends Error {}

export type Built = { body: string; rows: number };

const range = (from: string, to: string) => ({
	start: new Date(`${from}T00:00:00.000Z`),
	end: new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 86_400_000),
});

const REPORT_COLUMNS = [
	"Period",
	"Space",
	"Author",
	"Submission status",
	"Review status",
	"Submitted at",
	"Accomplishments",
	"Challenges",
	"Plans",
	"Tasks",
] as const;
const ATTENDANCE_COLUMNS = [
	"Space",
	"Person",
	"Check in",
	"Check out",
	"Minutes",
	"Flags",
	"In latitude",
	"In longitude",
	"Out latitude",
	"Out longitude",
] as const;
const AUDIT_COLUMNS = ["Time", "Person", "Action", "Summary"] as const;

type Row = (string | null)[];

/** @info - Pages of 500 by id so memory stays flat (D7), and stops with a clear error past the cap (D4). */
const collect = async (
	page: (after: number) => Promise<{ id: number; row: Row }[]>,
): Promise<Row[]> => {
	const out: Row[] = [];
	let after = 0;
	let bytes = 0;
	for (;;) {
		const batch = await page(after);
		if (batch.length === 0) return out;
		for (const item of batch) {
			bytes += item.row.reduce((n, c) => n + (c?.length ?? 0) + 1, 0);
			if (bytes > MAX_BYTES) throw new ExportTooLarge();
			out.push(item.row);
			after = item.id;
		}
	}
};

const person = (first: string | null, last: string | null) =>
	first ? `${first} ${last ?? ""}`.trim() : "";

const reportRows = (workspaceId: number, from: string, to: string) => {
	const { start, end } = range(from, to);
	return collect(async (after) => {
		const rows = await getReader()
			.select({
				id: reports.id,
				period: reportingPeriods.label,
				space: spaces.name,
				first: users.firstName,
				last: users.lastName,
				submission: reports.submissionStatus,
				review: reports.reviewStatus,
				submittedAt: reports.submittedAt,
				accomplishments: reports.accomplishments,
				challenges: reports.challenges,
				plans: reports.plans,
				tasks: reports.tasksSnapshot,
			})
			.from(reports)
			.innerJoin(reportingPeriods, eq(reportingPeriods.id, reports.periodId))
			.innerJoin(spaces, eq(spaces.id, reports.spaceId))
			.innerJoin(memberships, eq(memberships.id, reports.authorMembershipId))
			.innerJoin(users, eq(users.id, memberships.userId))
			.where(
				and(
					eq(reports.workspaceId, workspaceId),
					isNotNull(reports.submittedAt),
					isNull(reports.deletedAt),
					gte(reportingPeriods.startsAt, start),
					lt(reportingPeriods.startsAt, end),
					gt(reports.id, after),
				),
			)
			.orderBy(asc(reports.id))
			.limit(PAGE);
		return rows.map((r) => ({
			id: r.id,
			row: [
				r.period,
				r.space,
				person(r.first, r.last),
				r.submission,
				r.review,
				r.submittedAt?.toISOString() ?? "",
				htmlToText(r.accomplishments),
				htmlToText(r.challenges),
				htmlToText(r.plans),
				(r.tasks ?? []).map((t) => `${t.title} (${t.status})`).join("; "),
			],
		}));
	});
};

const auditRows = (workspaceId: number, from: string, to: string) => {
	const { start, end } = range(from, to);
	return collect(async (after) => {
		const rows = await getReader()
			.select({
				id: audit_logs.id,
				at: audit_logs.createdAt,
				action: audit_logs.action,
				summary: audit_logs.summary,
				first: users.firstName,
				last: users.lastName,
			})
			.from(audit_logs)
			.leftJoin(memberships, eq(memberships.id, audit_logs.actorMembershipId))
			.leftJoin(users, eq(users.id, memberships.userId))
			.where(
				and(
					eq(audit_logs.workspaceId, workspaceId),
					gte(audit_logs.createdAt, start),
					lt(audit_logs.createdAt, end),
					gt(audit_logs.id, after),
				),
			)
			.orderBy(asc(audit_logs.id))
			.limit(PAGE);
		return rows.map((r) => ({
			id: r.id,
			row: [r.at.toISOString(), person(r.first, r.last), r.action, r.summary],
		}));
	});
};

/** @info - The audit summary holds ids and key names only (D14), so nothing secret can reach the file. */
/** @info - Photo keys are never exported (spec: no photo links in the file). */
const attendanceRows = (workspaceId: number, from: string, to: string) => {
	const { start, end } = range(from, to);
	return collect(async (after) => {
		const rows = await getReader()
			.select({
				r: attendanceRecords,
				space: spaces.name,
				first: users.firstName,
				last: users.lastName,
			})
			.from(attendanceRecords)
			.innerJoin(spaces, eq(spaces.id, attendanceRecords.spaceId))
			.innerJoin(
				memberships,
				eq(memberships.id, attendanceRecords.membershipId),
			)
			.innerJoin(users, eq(users.id, memberships.userId))
			.where(
				and(
					eq(attendanceRecords.workspaceId, workspaceId),
					gte(attendanceRecords.checkInAt, start),
					lt(attendanceRecords.checkInAt, end),
					gt(attendanceRecords.id, after),
				),
			)
			.orderBy(asc(attendanceRecords.id))
			.limit(PAGE);
		const n = (v: number | null) => (v === null ? "" : String(v));
		return rows.map(({ r, space, first, last }) => ({
			id: r.id,
			row: [
				space,
				person(first, last),
				r.checkInAt.toISOString(),
				r.checkOutAt?.toISOString() ?? "",
				r.checkOutAt
					? String(
							Math.round(
								(r.checkOutAt.getTime() - r.checkInAt.getTime()) / 60_000,
							),
						)
					: "",
				r.flags.join("; "),
				n(r.checkInLat),
				n(r.checkInLng),
				n(r.checkOutLat),
				n(r.checkOutLng),
			],
		}));
	});
};

export const buildExport = async (a: {
	kind: "reports" | "audit" | "attendance";
	format: "csv" | "json";
	workspaceId: number;
	from: string;
	to: string;
}): Promise<Built> => {
	const columns =
		a.kind === "reports"
			? REPORT_COLUMNS
			: a.kind === "attendance"
				? ATTENDANCE_COLUMNS
				: AUDIT_COLUMNS;
	const rows =
		a.kind === "reports"
			? await reportRows(a.workspaceId, a.from, a.to)
			: a.kind === "attendance"
				? await attendanceRows(a.workspaceId, a.from, a.to)
				: await auditRows(a.workspaceId, a.from, a.to);
	const body =
		a.format === "csv"
			? toCsv(columns, rows)
			: JSON.stringify(
					rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))),
				);
	if (Buffer.byteLength(body) > MAX_BYTES) throw new ExportTooLarge();
	return { body, rows: rows.length };
};
