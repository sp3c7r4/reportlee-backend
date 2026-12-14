import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/postgres.db";
import { NotificationType } from "@/enums";
import { memberships } from "@/modules/membership/membership.model";
import { spaces } from "@/modules/space/space.model";
import { users } from "@/modules/user/user.model";
import { NotificationService } from "./notification.service";

/**
 * @info - The app events that tell a person something (audit-and-notifications D2). Called after
 * the transaction that made the change has committed, so a rolled-back change never notifies.
 * Nothing here throws: `notify` logs and swallows, and the lookups are guarded the same way, so
 * a missed notification can never undo a submit, an invitation or a role change (D3).
 *
 * The text holds no name, email or report content. `metadata.kind` is the event,
 * `metadata.category` is the switch on the preferences screen it belongs to, and
 * `metadata.href` is an in-app path.
 */

export type NotificationKind =
	| "report.submitted"
	| "invitation.sent"
	| "member.joined"
	| "role.changed"
	| "report.decided"
	| "comment.posted"
	| "task.assigned";

type Payload = {
	kind: NotificationKind;
	category: "decisions" | "invitations" | "tasks" | "comments";
	title: string;
	message: string;
	href: string;
	workspaceId: number;
};

const send = (userId: number, p: Payload) =>
	NotificationService.getInstance().notify(
		userId,
		NotificationType.SYSTEM,
		p.title,
		p.message,
		{
			kind: p.kind,
			category: p.category,
			href: p.href,
			workspaceId: String(p.workspaceId),
		},
	);

const guarded = async (work: () => Promise<void>) => {
	try {
		await work();
	} catch {
		/* @info - A lookup that fails is a missed notification, nothing more. */
	}
};

/** @info - A Membership's person, or null for a missing one. */
const userOf = async (membershipId: number) => {
	const [row] = await getDb()
		.select({ userId: memberships.userId })
		.from(memberships)
		.where(eq(memberships.id, membershipId))
		.limit(1);
	return row?.userId ?? null;
};

export const notifyMembership = (membershipId: number, p: Payload) =>
	guarded(async () => {
		const userId = await userOf(membershipId);
		if (userId !== null) await send(userId, p);
	});

/**
 * @info - The Head of the author's Space when there is one, otherwise the Workspace's active
 * Admins: the same people `ReportAccess.relation` makes reviewers. The author is never told
 * about their own report.
 */
export const notifyReviewers = (args: {
	workspaceId: number;
	spaceId: number | null;
	authorMembershipId: number;
	payload: Payload;
}) =>
	guarded(async () => {
		const db = getDb();
		let head: number | null = null;
		if (args.spaceId !== null) {
			const [space] = await db
				.select({ head: spaces.headMembershipId })
				.from(spaces)
				.where(eq(spaces.id, args.spaceId))
				.limit(1);
			head = space?.head ?? null;
		}
		const recipients =
			head !== null
				? [head]
				: (
						await db
							.select({ id: memberships.id })
							.from(memberships)
							.where(
								and(
									eq(memberships.workspaceId, args.workspaceId),
									eq(memberships.role, "admin"),
									eq(memberships.active, true),
								),
							)
					).map((r) => r.id);
		for (const id of recipients) {
			if (id === args.authorMembershipId) continue;
			const userId = await userOf(id);
			if (userId !== null) await send(userId, args.payload);
		}
	});

/** @info - An invitation reaches a person only if their email already has an account. */
export const notifyEmail = (email: string, p: Payload) =>
	guarded(async () => {
		const [row] = await getDb()
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, email.toLowerCase()))
			.limit(1);
		if (row) await send(row.id, p);
	});
