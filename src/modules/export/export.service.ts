import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { TTL } from "@/constants";
import { getDb } from "@/db/postgres.db";
import { JobNames } from "@/enums";
import { CodedConflictError, CodedForbiddenError } from "@/errors";
import { CodedRateLimitError } from "@/errors/CodedRateLimit";
import { throwNotFoundError } from "@/helpers/errors";
import { AuditLogService } from "@/modules/audit/audit-log.service";
import { resolveOrNotFound } from "@/modules/report/scope";
import { workspaces } from "@/modules/workspace/workspace.model";
import { CacheService } from "@/services/cache.service";
import { ExportQueueService } from "@/services/queues/export.queue.service";
import { StorageService } from "@/services/storage.service";
import { logger } from "@/utils";
import { buildExport, ExportTooLarge } from "./export.builder";
import type { ExportBody } from "./export.schema";

export const EXPORT_MESSAGES = {
	NOT_ADMIN: "Only a Workspace Admin can export.",
	AUDIT_PLAN: "Audit export is not on this plan.",
	ACTIVE: "An export is already being built. Wait for it to finish.",
	DAILY: "Five exports a day is the limit. Try again tomorrow.",
	NOT_READY: "The file is not ready yet.",
	NOT_FOUND: "Not found.",
	TOO_LARGE: "The file is too large. Choose a shorter date range.",
	FAILED: "The export could not be built. Try again.",
} as const;

export type ExportState = {
	id: string;
	workspaceId: number;
	kind: "reports" | "audit" | "attendance" | "orders" | "deliveries" | "stock";
	format: "csv" | "json";
	from: string;
	to: string;
	status: "queued" | "building" | "ready" | "failed";
	rows: number | null;
	bytes: number | null;
	createdAt: string;
	expiresAt: string;
	message: string | null;
	key: string | null;
};

const stateKey = (id: string) => `export:${id}`;
const lockKey = (ws: number) => `export:active:${ws}`;
const dayKey = (ws: number, now: Date) =>
	`export:count:${ws}:${now.toISOString().slice(0, 10).replaceAll("-", "")}`;
const DAILY_LIMIT = 5;

const publicState = ({ workspaceId: _w, key: _k, ...rest }: ExportState) =>
	rest;

/**
 * @info - Admin only, one active export per Workspace and five a day. The row query and the file
 * build live in `export.builder.ts`; this class owns the state, the guards and the audit lines.
 * The audit file is an Enterprise feature, checked here and not only hidden in the UI.
 */
export class ExportService {
	private static instance: ExportService;
	private readonly cache = CacheService.getInstance();
	private readonly audit = AuditLogService.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new ExportService();
		return this.instance;
	}
	private constructor() {}

	private adminOr404 = async (userId: number, workspaceId: number) => {
		const caller = await resolveOrNotFound(userId, workspaceId);
		if (caller.role !== "admin") {
			throw new CodedForbiddenError(EXPORT_MESSAGES.NOT_ADMIN, "NOT_ADMIN");
		}
		return caller;
	};

	request = async (
		userId: number,
		workspaceId: number,
		body: ExportBody,
		now: Date,
	) => {
		const caller = await this.adminOr404(userId, workspaceId);
		if (body.kind === "audit") {
			const [ws] = await getDb()
				.select({ plan: workspaces.plan })
				.from(workspaces)
				.where(eq(workspaces.id, workspaceId));
			if (ws?.plan !== "enterprise") {
				throw new CodedForbiddenError(EXPORT_MESSAGES.AUDIT_PLAN, "AUDIT_PLAN");
			}
		}
		/* @info - INCR is atomic: of two requests at the same moment only one gets 1. */
		if (
			(await this.cache.incrBy(lockKey(workspaceId), 1, TTL.IN_30_MINUTES)) > 1
		) {
			throw new CodedConflictError(EXPORT_MESSAGES.ACTIVE, "EXPORT_ACTIVE");
		}
		if (
			(await this.cache.incrBy(dayKey(workspaceId, now), 1, 2 * 86_400)) >
			DAILY_LIMIT
		) {
			await this.cache.delete(lockKey(workspaceId));
			throw new CodedRateLimitError(EXPORT_MESSAGES.DAILY, "EXPORT_DAILY");
		}

		const id = `ex_${randomBytes(6).toString("base64url").replace(/[-_]/g, "x")}`;
		const state: ExportState = {
			id,
			workspaceId,
			kind: body.kind,
			format: body.format,
			from: body.from,
			to: body.to,
			status: "queued",
			rows: null,
			bytes: null,
			createdAt: now.toISOString(),
			expiresAt: new Date(now.getTime() + TTL.IN_7_DAYS * 1000).toISOString(),
			message: null,
			key: null,
		};
		await this.cache.set(stateKey(id), state, TTL.IN_7_DAYS);
		try {
			await ExportQueueService.getInstance().add(JobNames.BUILD_EXPORT, {
				exportId: id,
			});
		} catch (error) {
			await this.cache.delete(lockKey(workspaceId));
			throw error;
		}
		await getDb().transaction((tx) =>
			this.audit.record(tx, {
				workspaceId,
				actorMembershipId: caller.membershipId,
				action: "export.requested",
				target: `export:${id}`,
				summary: `Export ${id} requested, ${body.kind} ${body.format} ${body.from} to ${body.to}`,
			}),
		);
		return publicState(state);
	};

	private load = async (id: string, workspaceId: number) => {
		const state = await this.cache.get<ExportState>(stateKey(id));
		if (!state || state.workspaceId !== workspaceId) {
			return throwNotFoundError(EXPORT_MESSAGES.NOT_FOUND);
		}
		return state;
	};

	status = async (userId: number, workspaceId: number, id: string) => {
		await this.adminOr404(userId, workspaceId);
		return publicState(await this.load(id, workspaceId));
	};

	download = async (
		userId: number,
		workspaceId: number,
		id: string,
		now: Date,
	) => {
		const caller = await this.adminOr404(userId, workspaceId);
		const state = await this.load(id, workspaceId);
		if (state.status !== "ready" || !state.key) {
			throw new CodedConflictError(
				EXPORT_MESSAGES.NOT_READY,
				"EXPORT_NOT_READY",
			);
		}
		const url = await StorageService.getInstance().generatePresignedDownloadUrl(
			{
				key: state.key,
				expiresIn: TTL.IN_5_MINUTES,
				responseContentDisposition: `attachment; filename="reportlee-${state.kind}-${state.from}-to-${state.to}.${state.format}"`,
			},
		);
		await getDb().transaction((tx) =>
			this.audit.record(tx, {
				workspaceId,
				actorMembershipId: caller.membershipId,
				action: "export.downloaded",
				target: `export:${id}`,
				summary: `Export ${id} downloaded`,
			}),
		);
		return {
			url,
			expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
		};
	};

	/** @info - The worker's job. Any failure ends as `failed` with a short message and releases the lock. */
	run = async (id: string) => {
		const state = await this.cache.get<ExportState>(stateKey(id));
		if (!state) return;
		const save = (patch: Partial<ExportState>) =>
			this.cache.set(stateKey(id), { ...state, ...patch }, TTL.IN_7_DAYS);
		await save({ status: "building" });
		let key: string | null = null;
		try {
			const built = await buildExport({
				kind: state.kind,
				format: state.format,
				workspaceId: state.workspaceId,
				from: state.from,
				to: state.to,
			});
			key = `exports/${state.workspaceId}/${id}.${state.format}`;
			await StorageService.getInstance().upload({
				key,
				body: Buffer.from(built.body, "utf8"),
				contentType:
					state.format === "csv"
						? "text/csv; charset=utf-8"
						: "application/json",
			});
			await save({
				status: "ready",
				rows: built.rows,
				bytes: Buffer.byteLength(built.body),
				key,
			});
		} catch (error) {
			logger.error(`[Export] ${id} failed`, {
				error: error instanceof Error ? error.message : "unknown",
			});
			if (key) {
				await StorageService.getInstance()
					.delete(key)
					.catch(() => undefined);
			}
			await save({
				status: "failed",
				message:
					error instanceof ExportTooLarge
						? EXPORT_MESSAGES.TOO_LARGE
						: EXPORT_MESSAGES.FAILED,
				key: null,
			});
		} finally {
			await this.cache.delete(lockKey(state.workspaceId));
		}
	};
}
