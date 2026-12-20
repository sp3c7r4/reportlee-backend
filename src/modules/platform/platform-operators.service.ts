import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { getDb, getReader } from "@/db/postgres.db";
import { user_roles } from "@/db/postgres.schema";
import { CodedConflictError } from "@/errors/CodedConflict";
import { throwNotFoundError } from "@/helpers/errors/throw-errors";
import { users } from "@/modules/user/user.model";
import { ROLE_CHANGE_LOCK_KEY } from "@/modules/user/user-role.repository";
import { CacheService } from "@/services/cache.service";
import { PLATFORM_MESSAGES } from "./platform.message";
import { recordPlatformAudit } from "./platform-audit.service";
import { sessionKey } from "./platform-auth.service";

const toOperator = (r: {
	id: number;
	firstName: string;
	lastName: string;
	email: string;
}) => ({
	id: String(r.id),
	name: `${r.firstName} ${r.lastName}`.trim(),
	email: r.email,
});

export class PlatformOperatorsService {
	private static instance: PlatformOperatorsService;
	static getInstance() {
		if (!this.instance) this.instance = new PlatformOperatorsService();
		return this.instance;
	}
	private constructor() {}

	list = async () => {
		const rows = await getReader()
			.select({
				id: users.id,
				firstName: users.firstName,
				lastName: users.lastName,
				email: users.email,
			})
			.from(user_roles)
			.innerJoin(users, eq(users.id, user_roles.userId))
			.where(and(eq(user_roles.role, "admin"), isNull(users.deletedAt)))
			.orderBy(users.id);
		return rows.map(toOperator);
	};

	/** @info - Never creates an account. The role is added beside the person's working role, not instead of it. */
	grant = async (actorId: number, email: string, ip?: string) => {
		const [user] = await getDb()
			.select()
			.from(users)
			.where(and(eq(users.email, email.toLowerCase()), isNull(users.deletedAt)))
			.limit(1);
		/* @info - A mistyped address must not hand the role to an unverified or suspended account. Same answer as "no account". */
		if (!user || !(user as any).emailVerified || (user as any).suspendedAt)
			return throwNotFoundError(PLATFORM_MESSAGES.NO_ACCOUNT);
		const inserted = await getDb()
			.insert(user_roles)
			.values({ userId: user.id, role: "admin" } as any)
			.onConflictDoNothing()
			.returning({ id: user_roles.id });
		if (inserted.length > 0) {
			await recordPlatformAudit({
				action: "operator.granted",
				actorUserId: actorId,
				targetType: "user",
				targetId: user.id,
				ip,
			});
		}
		return toOperator(user);
	};

	/**
	 * @info - The count sits inside the same advisory lock `replaceRoleGuarded` takes, so two operators
	 * revoking each other at once cannot both pass it and leave nobody.
	 */
	revoke = async (actorId: number, userId: number, ip?: string) => {
		const removed = await getDb().transaction(async (tx) => {
			await tx.execute(
				sql`select pg_advisory_xact_lock(${ROLE_CHANGE_LOCK_KEY})`,
			);
			const [held] = await tx
				.select({ id: user_roles.id })
				.from(user_roles)
				.where(
					and(eq(user_roles.userId, userId), eq(user_roles.role, "admin")),
				);
			if (!held) return false;
			const [{ count }] = (await tx
				.select({ count: sql<number>`count(*)::int` })
				.from(user_roles)
				.innerJoin(users, eq(users.id, user_roles.userId))
				.where(
					and(
						eq(user_roles.role, "admin"),
						ne(user_roles.userId, userId),
						isNull(users.deletedAt),
						isNull(users.suspendedAt),
					),
				)) as [{ count: number }];
			if (count === 0) {
				throw new CodedConflictError(
					PLATFORM_MESSAGES.LAST_OPERATOR,
					"LAST_OPERATOR",
				);
			}
			await tx
				.delete(user_roles)
				.where(
					and(eq(user_roles.userId, userId), eq(user_roles.role, "admin")),
				);
			return true;
		});
		if (!removed) return throwNotFoundError(PLATFORM_MESSAGES.NO_ACCOUNT);
		await CacheService.getInstance().delete(sessionKey(userId));
		await recordPlatformAudit({
			action: "operator.revoked",
			actorUserId: actorId,
			targetType: "user",
			targetId: userId,
			ip,
		});
		return { id: String(userId) };
	};
}
