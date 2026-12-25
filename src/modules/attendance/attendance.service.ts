import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { getDb, getReader } from "@/db/postgres.db";
import { CodedConflictError, CodedForbiddenError, FieldError } from "@/errors";
import { isUniqueConstraintError } from "@/helpers/db.helper";
import { throwNotFoundError } from "@/helpers/errors";
import { generateMediaKey } from "@/helpers/id-generators";
import { AuditLogService } from "@/modules/audit/audit-log.service";
import { memberships } from "@/modules/membership/membership.model";
import type { Caller } from "@/modules/membership/membership.service";
import { spaces } from "@/modules/space/space.model";
import { users } from "@/modules/user/user.model";
import { workspaces } from "@/modules/workspace/workspace.model";
import { StorageService } from "@/services/storage.service";
import {
	ATTENDANCE_CODES,
	ATTENDANCE_MESSAGES as M,
} from "./attendance.message";
import {
	type AttendanceRecordRow,
	attendanceCorrections,
	attendanceRecords,
	type ShiftTimes,
} from "./attendance.model";
import {
	type CheckBody,
	type CorrectionBody,
	type ListQuery,
	type LocationBody,
	PHOTO_TYPES,
	type PhotoPresignBody,
} from "./attendance.schema";

/** @info - A reading worse than this many metres is flagged, not refused (D3). */
export const WEAK_METRES = 100;
const PHOTO_LINK_SECONDS = 300;

export type AttendanceFlag = "no_location" | "weak_location";

export interface AttendanceDto {
	id: string;
	spaceId: string;
	spaceName: string;
	checkInAt: string;
	checkOutAt: string | null;
	durationMinutes: number | null;
	open: boolean;
	flags: string[];
	inLocation: { latitude: number; longitude: number; accuracy: number } | null;
	outLocation: { latitude: number; longitude: number; accuracy: number } | null;
	/** @info - False for a shift an Admin closed: there is no check-out photo to open. */
	outPhoto: boolean;
	corrections: CorrectionDto[];
}
export interface CorrectionDto {
	byName: string;
	reason: string;
	at: string;
	before: ShiftTimes;
}
export interface AttendanceRowDto extends AttendanceDto {
	membershipId: string;
	personName: string;
}

const place = (
	lat: number | null,
	lng: number | null,
	accuracy: number | null,
) =>
	lat === null || lng === null
		? null
		: { latitude: lat, longitude: lng, accuracy: accuracy ?? 0 };

export const flagsFor = (location: LocationBody | null | undefined) => {
	if (!location) return ["no_location"];
	return location.accuracy > WEAK_METRES ? ["weak_location"] : [];
};

const toDto = (r: AttendanceRecordRow, spaceName: string): AttendanceDto => ({
	id: String(r.id),
	spaceId: String(r.spaceId),
	spaceName,
	checkInAt: r.checkInAt.toISOString(),
	checkOutAt: r.checkOutAt?.toISOString() ?? null,
	durationMinutes: r.checkOutAt
		? Math.max(
				0,
				Math.round((r.checkOutAt.getTime() - r.checkInAt.getTime()) / 60_000),
			)
		: null,
	open: r.checkOutAt === null,
	flags: r.flags,
	inLocation: place(r.checkInLat, r.checkInLng, r.checkInAccuracy),
	outLocation: place(r.checkOutLat, r.checkOutLng, r.checkOutAccuracy),
	outPhoto: r.checkOutPhotoKey !== null,
	corrections: [],
});

/** @info - Adds each record's corrections, oldest first, in one query. */
const withCorrections = async <T extends AttendanceDto>(
	items: T[],
): Promise<T[]> => {
	if (items.length === 0) return items;
	const found = await getReader()
		.select({
			c: attendanceCorrections,
			first: users.firstName,
			last: users.lastName,
		})
		.from(attendanceCorrections)
		.innerJoin(
			memberships,
			eq(memberships.id, attendanceCorrections.actorMembershipId),
		)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(
			inArray(
				attendanceCorrections.recordId,
				items.map((i) => Number(i.id)),
			),
		)
		.orderBy(asc(attendanceCorrections.id));
	return items.map((item) => ({
		...item,
		corrections: found
			.filter((x) => String(x.c.recordId) === item.id)
			.map((x) => ({
				byName: `${x.first ?? ""} ${x.last ?? ""}`.trim(),
				reason: x.c.reason,
				at: x.c.createdAt.toISOString(),
				before: x.c.before,
			})),
	}));
};

const ownPrefix = (workspaceId: number, membershipId: number) =>
	`reportlee/attendance/${workspaceId}/${membershipId}/`;

/** @info - A key from the caller's own presign in this Workspace, so nobody attaches another's file (D5). */
const ownedPhoto = (caller: Caller, key: string) => {
	if (
		!key.startsWith(ownPrefix(caller.workspaceId, caller.membershipId)) ||
		key.includes("..") ||
		!/\.(jpg|png|webp)$/.test(key)
	) {
		throw new FieldError({ photoKey: M.PHOTO_INVALID });
	}
	return key;
};

/**
 * @info - Check-in and check-out. The server stamps every time (D2). The Space is the caller's own,
 * never from the body. Staff and Heads record attendance; an Admin has no Space and does not.
 */
export class AttendanceService {
	private static instance: AttendanceService;
	private readonly audit = AuditLogService.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new AttendanceService();
		return this.instance;
	}
	private constructor() {}

	private assertRecorder = (caller: Caller): number => {
		if (caller.role === "admin" || caller.spaceId === null)
			throw new FieldError({ space: M.NO_SPACE });
		return caller.spaceId;
	};

	private assertWritable = async (workspaceId: number) => {
		const [ws] = await getReader()
			.select({ readOnly: workspaces.readOnly })
			.from(workspaces)
			.where(eq(workspaces.id, workspaceId));
		if (ws?.readOnly)
			throw new CodedForbiddenError(M.READ_ONLY, "WORKSPACE_READ_ONLY");
	};

	/** @info - A signed PUT for one photo. The size is signed too, so a bigger body is refused by the bucket. */
	presignPhoto = async (caller: Caller, body: PhotoPresignBody) => {
		this.assertRecorder(caller);
		const ext = PHOTO_TYPES[body.contentType as keyof typeof PHOTO_TYPES];
		const key = generateMediaKey(
			"attendance",
			ext,
			`${caller.workspaceId}/${caller.membershipId}`,
		);
		const signed =
			await StorageService.getInstance().generatePresignedUploadUrl({
				key,
				contentType: body.contentType,
				contentLength: body.size,
				expiresIn: 300,
			});
		return { uploadUrl: signed.url, key: signed.key };
	};

	checkIn = async (caller: Caller, body: CheckBody): Promise<AttendanceDto> => {
		const spaceId = this.assertRecorder(caller);
		await this.assertWritable(caller.workspaceId);
		const photoKey = ownedPhoto(caller, body.photoKey);
		try {
			const [row] = await getDb()
				.insert(attendanceRecords)
				.values({
					workspaceId: caller.workspaceId,
					membershipId: caller.membershipId,
					spaceId,
					checkInAt: new Date(),
					checkInPhotoKey: photoKey,
					checkInLat: body.location?.latitude ?? null,
					checkInLng: body.location?.longitude ?? null,
					checkInAccuracy: body.location?.accuracy ?? null,
					flags: flagsFor(body.location),
				})
				.returning();
			if (!row) throw new Error("attendance insert failed");
			return toDto(row, caller.spaceName ?? "");
		} catch (error) {
			/* @info - The partial unique index is the lock: of two parallel check-ins one wins (AC3). */
			/* @info - drizzle wraps the driver error, so the Postgres code sits on `cause`. */
			const pg = (error as { cause?: unknown }).cause ?? error;
			if (isUniqueConstraintError(pg, "attendance_one_open"))
				throw new CodedConflictError(
					M.ALREADY_OPEN,
					ATTENDANCE_CODES.ALREADY_OPEN,
				);
			throw error;
		}
	};

	checkOut = async (
		caller: Caller,
		body: CheckBody,
	): Promise<AttendanceDto> => {
		this.assertRecorder(caller);
		const photoKey = ownedPhoto(caller, body.photoKey);
		const extra = flagsFor(body.location).map((f) => `out_${f}`);
		const [row] = await getDb()
			.update(attendanceRecords)
			.set({
				checkOutAt: new Date(),
				checkOutPhotoKey: photoKey,
				checkOutLat: body.location?.latitude ?? null,
				checkOutLng: body.location?.longitude ?? null,
				checkOutAccuracy: body.location?.accuracy ?? null,
				flags: sql`${attendanceRecords.flags} || ${sql.raw(
					`ARRAY[${extra.map((f) => `'${f}'`).join(",")}]::text[]`,
				)}`,
			})
			.where(
				and(
					eq(attendanceRecords.membershipId, caller.membershipId),
					isNull(attendanceRecords.checkOutAt),
				),
			)
			.returning();
		if (!row)
			throw new CodedConflictError(
				M.NOTHING_OPEN,
				ATTENDANCE_CODES.NOTHING_OPEN,
			);
		return toDto(row, caller.spaceName ?? "");
	};

	private todayIn = async (workspaceId: number) => {
		const [ws] = await getReader()
			.select({ tz: workspaces.timeZone })
			.from(workspaces)
			.where(eq(workspaces.id, workspaceId));
		const tz = ws?.tz ?? "UTC";
		const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(
			new Date(),
		);
		return { tz, today };
	};

	/** @info - Dates are days in the Workspace time zone, not UTC (spec: times in the Workspace zone). */
	private range = async (workspaceId: number, from?: string, to?: string) => {
		const { tz, today } = await this.todayIn(workspaceId);
		const start = from ?? to ?? today;
		const end = to ?? from ?? today;
		return sql`${attendanceRecords.checkInAt} >= (${start}::date)::timestamp AT TIME ZONE ${tz}
			AND ${attendanceRecords.checkInAt} < ((${end}::date + 1)::timestamp AT TIME ZONE ${tz})`;
	};

	mine = async (caller: Caller, query: ListQuery) => {
		const where = and(
			eq(attendanceRecords.membershipId, caller.membershipId),
			await this.range(caller.workspaceId, query.from, query.to),
			...(query.cursor ? [lt(attendanceRecords.id, Number(query.cursor))] : []),
		);
		const rows = await getReader()
			.select({ r: attendanceRecords, space: spaces.name })
			.from(attendanceRecords)
			.innerJoin(spaces, eq(spaces.id, attendanceRecords.spaceId))
			.where(where)
			.orderBy(desc(attendanceRecords.id))
			.limit(query.limit + 1);
		const page = this.page(
			rows.map((x) => toDto(x.r, x.space)),
			query.limit,
		);
		return { ...page, items: await withCorrections(page.items) };
	};

	private page = <T extends { id: string }>(items: T[], limit: number) => ({
		items: items.slice(0, limit),
		nextCursor: items.length > limit ? (items[limit - 1]?.id ?? null) : null,
	});

	/** @info - Heads see the Space they head, Admins all. Staff are refused (spec: scope follows role). */
	private reviewScope = (caller: Caller, spaceId?: string): number | null => {
		if (caller.role === "staff")
			throw new CodedForbiddenError(
				M.NOT_REVIEWER,
				ATTENDANCE_CODES.NOT_REVIEWER,
			);
		if (caller.role === "head") {
			/* @info - A Head with no Space has nothing to review. A null scope would mean the whole Workspace. */
			if (
				caller.spaceId === null ||
				(spaceId && Number(spaceId) !== caller.spaceId)
			)
				throw new CodedForbiddenError(
					M.NOT_REVIEWER,
					ATTENDANCE_CODES.NOT_REVIEWER,
				);
			return caller.spaceId;
		}
		return spaceId ? Number(spaceId) : null;
	};

	review = async (caller: Caller, query: ListQuery) => {
		const scope = this.reviewScope(caller, query.spaceId);
		const where = and(
			eq(attendanceRecords.workspaceId, caller.workspaceId),
			...(scope !== null ? [eq(attendanceRecords.spaceId, scope)] : []),
			await this.range(caller.workspaceId, query.from, query.to),
			...(query.cursor ? [lt(attendanceRecords.id, Number(query.cursor))] : []),
		);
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
			.where(where)
			.orderBy(desc(attendanceRecords.id))
			.limit(query.limit + 1);
		const page = this.page(
			rows.map(
				(x): AttendanceRowDto => ({
					...toDto(x.r, x.space),
					membershipId: String(x.r.membershipId),
					personName: `${x.first ?? ""} ${x.last ?? ""}`.trim(),
				}),
			),
			query.limit,
		);
		return { ...page, items: await withCorrections(page.items) };
	};

	/**
	 * @info - An Admin fixes a wrong time. The row is locked so the merged times are checked against
	 * what is really there, and the old values are kept in the same transaction.
	 */
	correct = async (
		caller: Caller,
		id: number,
		body: CorrectionBody,
	): Promise<AttendanceRowDto> => {
		if (caller.role !== "admin")
			throw new CodedForbiddenError(
				M.NOT_CORRECTOR,
				ATTENDANCE_CODES.NOT_ADMIN,
			);
		await this.assertWritable(caller.workspaceId);
		const now = Date.now();
		await getDb().transaction(async (tx) => {
			const [row] = await tx
				.select()
				.from(attendanceRecords)
				.where(
					and(
						eq(attendanceRecords.id, id),
						eq(attendanceRecords.workspaceId, caller.workspaceId),
					),
				)
				.for("update");
			if (!row) return throwNotFoundError(M.NOT_FOUND);
			const checkInAt = body.checkInAt
				? new Date(body.checkInAt)
				: row.checkInAt;
			const checkOutAt = body.checkOutAt
				? new Date(body.checkOutAt)
				: row.checkOutAt;
			if (body.checkInAt && checkInAt.getTime() > now)
				throw new FieldError({ checkInAt: M.TIME_FUTURE });
			if (body.checkOutAt && checkOutAt && checkOutAt.getTime() > now)
				throw new FieldError({ checkOutAt: M.TIME_FUTURE });
			if (checkOutAt && checkOutAt < checkInAt)
				throw new FieldError({ checkOutAt: M.OUT_BEFORE_IN });
			await tx
				.update(attendanceRecords)
				.set({ checkInAt, checkOutAt })
				.where(eq(attendanceRecords.id, id));
			await tx.insert(attendanceCorrections).values({
				workspaceId: caller.workspaceId,
				recordId: id,
				actorMembershipId: caller.membershipId,
				reason: body.reason,
				before: {
					checkInAt: row.checkInAt.toISOString(),
					checkOutAt: row.checkOutAt?.toISOString() ?? null,
				},
				after: {
					checkInAt: checkInAt.toISOString(),
					checkOutAt: checkOutAt?.toISOString() ?? null,
				},
			});
			await this.audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "attendance.corrected",
				target: `attendance:${id}`,
				summary: `Times corrected for record ${id}`,
			});
		});
		const [found] = await getReader()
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
			.where(eq(attendanceRecords.id, id));
		if (!found) return throwNotFoundError(M.NOT_FOUND);
		const [dto] = await withCorrections([
			{
				...toDto(found.r, found.space),
				membershipId: String(found.r.membershipId),
				personName: `${found.first ?? ""} ${found.last ?? ""}`.trim(),
			},
		]);
		return dto as AttendanceRowDto;
	};

	/** @info - Owner, the Head of that Space, or an Admin. A look by anyone else is audited (spec). */
	photoLink = async (caller: Caller, id: number, side: "in" | "out") => {
		const [row] = await getReader()
			.select()
			.from(attendanceRecords)
			.where(
				and(
					eq(attendanceRecords.id, id),
					eq(attendanceRecords.workspaceId, caller.workspaceId),
				),
			);
		if (!row) return throwNotFoundError(M.NOT_FOUND);
		const owner = row.membershipId === caller.membershipId;
		const reviewer =
			caller.role === "admin" ||
			(caller.role === "head" && caller.spaceId === row.spaceId);
		if (!owner && !reviewer) return throwNotFoundError(M.NOT_FOUND);
		const key = side === "in" ? row.checkInPhotoKey : row.checkOutPhotoKey;
		if (!key) return throwNotFoundError(M.NOT_FOUND);
		if (!owner) {
			await getDb().transaction((tx) =>
				this.audit.record(tx, {
					workspaceId: caller.workspaceId,
					actorMembershipId: caller.membershipId,
					action: "attendance.photo_viewed",
					target: `attendance:${row.id}`,
					summary: `Photo ${side} viewed for record ${row.id}`,
				}),
			);
		}
		const url = await StorageService.getInstance().generatePresignedDownloadUrl(
			{
				key,
				expiresIn: PHOTO_LINK_SECONDS,
			},
		);
		return { url, expiresInSeconds: PHOTO_LINK_SECONDS };
	};
}
