import { and, desc, eq, ilike, isNull, ne, or, sql } from "drizzle-orm";
import { getReader } from "@/db/postgres.db";
import { memberships } from "@/modules/membership/membership.model";
import type { Caller } from "@/modules/membership/membership.service";
import { reports } from "@/modules/report/report.model";
import { htmlToText } from "@/modules/report/report-sanitizer";
import { reportingPeriods } from "@/modules/schedule/schedule.model";
import { users } from "@/modules/user/user.model";

export type SearchHitDto = {
	reportId: string;
	periodLabel: string;
	authorName: string;
	snippet: string;
	submittedAt: string | null;
};

/** @info - `%`, `_` and the escape character mean themselves in a search box, never a pattern. */
export const escapeLike = (q: string) => q.replace(/[\\%_]/g, (m) => `\\${m}`);

const SNIPPET = 140;

/** @info - Plain text around the first match, so the person sees why a report matched. */
export const snippetOf = (text: string, q: string): string | null => {
	const at = text.toLowerCase().indexOf(q.toLowerCase());
	if (at < 0) return null;
	const start = Math.max(0, at - 40);
	const end = Math.min(text.length, at + q.length + SNIPPET - 40);
	return `${start > 0 ? "..." : ""}${text.slice(start, end).trim()}${end < text.length ? "..." : ""}`;
};

/**
 * @info - One scope rule for what a search may return, the same one `ReportAccess` gives a read:
 * a Staff member finds their own reports, a Head finds their own and their Space, an Admin finds
 * every submitted report in the Workspace. Drafts are never returned except to their author.
 * The scope is in the SQL, so a report outside it is never read, let alone filtered after.
 */
export class SearchService {
	private static instance: SearchService;
	static getInstance() {
		if (!this.instance) this.instance = new SearchService();
		return this.instance;
	}
	private constructor() {}

	search = async (
		caller: Caller,
		q: string,
		limit: number,
	): Promise<SearchHitDto[]> => {
		const pattern = `%${escapeLike(q)}%`;
		const own = eq(reports.authorMembershipId, caller.membershipId);
		const submitted = ne(reports.submissionStatus, "draft");
		const scope =
			caller.role === "admin"
				? or(own, submitted)
				: caller.role === "head"
					? or(own, and(submitted, eq(reports.spaceId, caller.spaceId ?? -1)))
					: own;
		const rows = await getReader()
			.select({
				id: reports.id,
				accomplishments: reports.accomplishments,
				challenges: reports.challenges,
				plans: reports.plans,
				submittedAt: reports.submittedAt,
				periodLabel: reportingPeriods.label,
				firstName: users.firstName,
				lastName: users.lastName,
			})
			.from(reports)
			.innerJoin(memberships, eq(memberships.id, reports.authorMembershipId))
			.innerJoin(users, eq(users.id, memberships.userId))
			.innerJoin(reportingPeriods, eq(reportingPeriods.id, reports.periodId))
			.where(
				and(
					eq(reports.workspaceId, caller.workspaceId),
					isNull(reports.deletedAt),
					scope,
					or(
						ilike(reports.accomplishments, pattern),
						ilike(reports.challenges, pattern),
						ilike(reports.plans, pattern),
					),
				),
			)
			.orderBy(
				desc(sql`coalesce(${reports.submittedAt}, ${reports.updatedAt})`),
			)
			/* @info - Over-fetch: a match inside markup (a tag name) is dropped below, after the text is read. */
			.limit(limit * 3);

		const hits: SearchHitDto[] = [];
		for (const r of rows) {
			const text = [r.accomplishments, r.challenges, r.plans]
				.map(htmlToText)
				.join(" ");
			const snippet = snippetOf(text, q);
			if (snippet === null) continue;
			hits.push({
				reportId: String(r.id),
				periodLabel: r.periodLabel,
				authorName: `${r.firstName} ${r.lastName ?? ""}`.trim(),
				snippet,
				submittedAt: r.submittedAt?.toISOString() ?? null,
			});
			if (hits.length === limit) break;
		}
		return hits;
	};
}
