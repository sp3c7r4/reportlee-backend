import { and, eq } from "drizzle-orm";
import { TTL } from "@/constants";
import { getDb, getReader } from "@/db/postgres.db";
import { EmailTemplates } from "@/enums";
import { EmailJobNames } from "@/enums/queue/queue.enums";
import { FieldError } from "@/errors";
import { CodedRateLimitError } from "@/errors/CodedRateLimit";
import { AuditLogService } from "@/modules/audit/audit-log.service";
import { memberships } from "@/modules/membership/membership.model";
import type { Caller } from "@/modules/membership/membership.service";
import { users } from "@/modules/user/user.model";
import { workspaces } from "@/modules/workspace/workspace.model";
import { CacheService } from "@/services/cache.service";
import { EmailQueueService } from "@/services/queues/email.queue.service";
import { STOCK_MESSAGES as M } from "./stock.message";
import { suppliers } from "./stock.model";

const DAILY_CAP = 50;
type Kind = "order" | "delivery";
interface Shareable {
	id: string;
	supplierId: string;
	supplierName: string;
	number?: string;
	ref?: string | null;
	lines: { name: string; unit: string; quantity: string }[];
}

/** @info - D7. The cap is per Workspace per day, counted before anything is queued, so the provider never sees the 51st. */
const spend = async (workspaceId: number) => {
	const redis = CacheService.getInstance().getRedisClient();
	const key = `stock:email:${workspaceId}:${new Date().toISOString().slice(0, 10)}`;
	const used = await redis.incr(key);
	if (used === 1) await redis.expire(key, TTL.IN_24_HOURS);
	if (used > DAILY_CAP)
		throw new CodedRateLimitError(
			M.EMAIL_LIMIT,
			"EMAIL_LIMIT",
			TTL.IN_24_HOURS,
		);
};

/** @info - Queued, never inline. Lines go in the body; the recipient is already checked by the caller. */
export const sendRecordEmail = async (
	caller: Caller,
	kind: Kind,
	record: Shareable,
	to: string,
) => {
	await spend(caller.workspaceId);
	const [w] = await getReader()
		.select({ name: workspaces.name })
		.from(workspaces)
		.where(eq(workspaces.id, caller.workspaceId));
	const title =
		kind === "order"
			? `Purchase order ${record.number}`
			: `Delivery note ${record.ref ?? record.id}`;
	await EmailQueueService.getInstance().add(
		EmailJobNames.RECORD_SHARE as never,
		{
			message: { to, subject: `${title} from ${w?.name ?? "Reportlee"}` },
			template: EmailTemplates.RECORD_SHARE,
			locals: {
				title,
				intro: `${w?.name ?? "A Workspace"} shared this ${kind === "order" ? "purchase order" : "delivery note"} with you.`,
				/* @info - "30.000" reads as "30" in an email. */
				lines: record.lines.map((l) => ({
					...l,
					quantity: l.quantity.includes(".")
						? l.quantity.replace(/\.?0+$/, "")
						: l.quantity,
				})),
				footer:
					"Quantities only. Reply to the person who sent this for anything else.",
			},
			idempotencyKey: `record-share:${kind}:${record.id}:${to}:${Date.now()}`,
		},
		{ removeOnComplete: true, removeOnFail: { age: 86400 } },
	);
};

/**
 * @info - Emailing a record goes only to the supplier's saved address or to an active Member of this Workspace,
 * so the feature cannot become a mail relay (AC11).
 */
export const emailRecord = async (
	caller: Caller,
	kind: Kind,
	record: Shareable,
	recipient: string,
) => {
	let address: string | null = null;
	if (recipient === "supplier") {
		const [s] = await getReader()
			.select({ email: suppliers.email })
			.from(suppliers)
			.where(
				and(
					eq(suppliers.id, Number(record.supplierId)),
					eq(suppliers.workspaceId, caller.workspaceId),
				),
			);
		if (!s?.email) throw new FieldError({ to: M.SUPPLIER_NO_EMAIL });
		address = s.email;
	} else {
		const [m] = await getReader()
			.select({ email: users.email })
			.from(memberships)
			.innerJoin(users, eq(users.id, memberships.userId))
			.where(
				and(
					eq(memberships.id, Number(recipient)),
					eq(memberships.workspaceId, caller.workspaceId),
					eq(memberships.active, true),
				),
			);
		if (!m) throw new FieldError({ to: M.RECIPIENT });
		address = m.email;
	}
	await sendRecordEmail(caller, kind, record, address);
	await getDb().transaction((tx) =>
		AuditLogService.getInstance().record(tx, {
			workspaceId: caller.workspaceId,
			actorMembershipId: caller.membershipId,
			action: kind === "order" ? "order.emailed" : "delivery.emailed",
			target: `${kind}:${record.id}`,
			summary: `${kind} ${record.id} emailed to ${recipient === "supplier" ? "the supplier" : `member ${recipient}`}`,
		}),
	);
	return { queued: true };
};
