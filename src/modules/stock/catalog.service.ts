import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb, getReader } from "@/db/postgres.db";
import { CodedConflictError, FieldError } from "@/errors";
import { throwNotFoundError } from "@/helpers/errors";
import { isUniqueViolation } from "@/helpers/pg-error";
import { AuditLogService } from "@/modules/audit/audit-log.service";
import type { Caller } from "@/modules/membership/membership.service";
import {
	assertManager,
	assertSpaceAccess,
	assertWritable,
	listSpace,
	spaceFor,
} from "./stock.common";
import { STOCK_MESSAGES as M } from "./stock.message";
import { materialMovements, materials, suppliers } from "./stock.model";

const audit = AuditLogService.getInstance();

const materialDto = (m: typeof materials.$inferSelect) => ({
	id: String(m.id),
	name: m.name,
	unit: m.unit,
	sku: m.sku,
	archived: m.archivedAt !== null,
});
const supplierDto = (s: typeof suppliers.$inferSelect) => ({
	id: String(s.id),
	name: s.name,
	email: s.email,
	phone: s.phone,
	archived: s.archivedAt !== null,
});

/** @info - Materials, suppliers and stock. Staff read; Heads and Admins write the catalog (AC1). */
export class CatalogService {
	private static instance: CatalogService;
	static getInstance() {
		if (!CatalogService.instance)
			CatalogService.instance = new CatalogService();
		return CatalogService.instance;
	}
	private constructor() {}

	listMaterials = async (caller: Caller) =>
		(
			await getReader()
				.select()
				.from(materials)
				.where(
					and(
						eq(materials.workspaceId, caller.workspaceId),
						isNull(materials.archivedAt),
					),
				)
				.orderBy(materials.name)
		).map(materialDto);

	private ownMaterial = async (caller: Caller, id: number) => {
		const [m] = await getDb()
			.select()
			.from(materials)
			.where(
				and(
					eq(materials.id, id),
					eq(materials.workspaceId, caller.workspaceId),
				),
			);
		return m ?? throwNotFoundError(M.NOT_FOUND);
	};

	createMaterial = async (
		caller: Caller,
		body: { name: string; unit: string; sku?: string },
	) => {
		assertManager(caller);
		await assertWritable(caller.workspaceId);
		try {
			return await getDb().transaction(async (tx) => {
				const [row] = await tx
					.insert(materials)
					.values({ workspaceId: caller.workspaceId, ...body })
					.returning();
				if (!row) throw new Error("material insert failed");
				await audit.record(tx, {
					workspaceId: caller.workspaceId,
					actorMembershipId: caller.membershipId,
					action: "material.created",
					target: `material:${row.id}`,
					summary: `Material ${row.id} created`,
				});
				return materialDto(row);
			});
		} catch (error) {
			if (isUniqueViolation(error))
				throw new CodedConflictError(M.NAME_TAKEN, "NAME_TAKEN");
			throw error;
		}
	};

	updateMaterial = async (
		caller: Caller,
		id: number,
		body: { name?: string; unit?: string; sku?: string },
	) => {
		assertManager(caller);
		await assertWritable(caller.workspaceId);
		await this.ownMaterial(caller, id);
		try {
			return await getDb().transaction(async (tx) => {
				const [row] = await tx
					.update(materials)
					.set(
						Object.keys(body).length > 0
							? body
							: { workspaceId: caller.workspaceId },
					)
					.where(eq(materials.id, id))
					.returning();
				if (!row) throw new Error("material update failed");
				await audit.record(tx, {
					workspaceId: caller.workspaceId,
					actorMembershipId: caller.membershipId,
					action: "material.updated",
					target: `material:${id}`,
					summary: `Material ${id} changed: ${Object.keys(body).join(", ")}`,
				});
				return materialDto(row);
			});
		} catch (error) {
			if (isUniqueViolation(error))
				throw new CodedConflictError(M.NAME_TAKEN, "NAME_TAKEN");
			throw error;
		}
	};

	/** @info - Archived materials are not offered, and stay on every old record (AC1). */
	archiveMaterial = async (caller: Caller, id: number) => {
		assertManager(caller);
		await this.ownMaterial(caller, id);
		return getDb().transaction(async (tx) => {
			const [row] = await tx
				.update(materials)
				.set({ archivedAt: new Date() })
				.where(eq(materials.id, id))
				.returning();
			if (!row) throw new Error("material archive failed");
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "material.archived",
				target: `material:${id}`,
				summary: `Material ${id} archived`,
			});
			return materialDto(row);
		});
	};

	listSuppliers = async (caller: Caller) =>
		(
			await getReader()
				.select()
				.from(suppliers)
				.where(
					and(
						eq(suppliers.workspaceId, caller.workspaceId),
						isNull(suppliers.archivedAt),
					),
				)
				.orderBy(suppliers.name)
		).map(supplierDto);

	createSupplier = async (
		caller: Caller,
		body: { name: string; email?: string; phone?: string },
	) => {
		assertManager(caller);
		await assertWritable(caller.workspaceId);
		return getDb().transaction(async (tx) => {
			const [row] = await tx
				.insert(suppliers)
				.values({ workspaceId: caller.workspaceId, ...body })
				.returning();
			if (!row) throw new Error("supplier insert failed");
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "supplier.created",
				target: `supplier:${row.id}`,
				summary: `Supplier ${row.id} created`,
			});
			return supplierDto(row);
		});
	};

	updateSupplier = async (
		caller: Caller,
		id: number,
		body: { name?: string; email?: string; phone?: string },
	) => {
		assertManager(caller);
		await assertWritable(caller.workspaceId);
		const [own] = await getDb()
			.select({ id: suppliers.id })
			.from(suppliers)
			.where(
				and(
					eq(suppliers.id, id),
					eq(suppliers.workspaceId, caller.workspaceId),
				),
			);
		if (!own) return throwNotFoundError(M.NOT_FOUND);
		return getDb().transaction(async (tx) => {
			const [row] = await tx
				.update(suppliers)
				.set(
					Object.keys(body).length > 0
						? body
						: { workspaceId: caller.workspaceId },
				)
				.where(eq(suppliers.id, id))
				.returning();
			if (!row) throw new Error("supplier update failed");
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "supplier.updated",
				target: `supplier:${id}`,
				summary: `Supplier ${id} changed: ${Object.keys(body).join(", ")}`,
			});
			return supplierDto(row);
		});
	};

	/** @info - On hand is the sum of signed movements for a Space. Negative is allowed and flagged (D8). */
	stock = async (caller: Caller, spaceId?: string) => {
		const space = listSpace(caller, spaceId);
		const rows = await getReader()
			.select({
				materialId: materials.id,
				name: materials.name,
				unit: materials.unit,
				spaceId: materialMovements.spaceId,
				onHand: sql<string>`coalesce(sum(${materialMovements.quantity}), 0)::numeric(14,3)::text`,
			})
			.from(materials)
			.leftJoin(
				materialMovements,
				and(
					eq(materialMovements.materialId, materials.id),
					space === null ? undefined : eq(materialMovements.spaceId, space),
				),
			)
			.where(
				and(
					eq(materials.workspaceId, caller.workspaceId),
					isNull(materials.archivedAt),
				),
			)
			.groupBy(
				materials.id,
				materials.name,
				materials.unit,
				materialMovements.spaceId,
			)
			.orderBy(materials.name);
		return rows.map((r) => ({
			materialId: String(r.materialId),
			name: r.name,
			unit: r.unit,
			spaceId: r.spaceId === null ? null : String(r.spaceId),
			onHand: r.onHand,
			negative: Number(r.onHand) < 0,
		}));
	};

	private move = async (
		caller: Caller,
		input: { spaceId?: string; materialId: string },
		signed: string,
		kind: "used" | "adjusted",
		reason: string | undefined,
	) => {
		await assertWritable(caller.workspaceId);
		const spaceId = await spaceFor(caller, input.spaceId);
		assertSpaceAccess(caller, spaceId);
		const material = await this.ownMaterial(caller, Number(input.materialId));
		if (material.archivedAt)
			throw new FieldError({ materialId: M.MATERIAL_INVALID });
		return getDb().transaction(async (tx) => {
			const [row] = await tx
				.insert(materialMovements)
				.values({
					workspaceId: caller.workspaceId,
					spaceId,
					materialId: material.id,
					kind,
					quantity: signed,
					reason: reason ?? null,
					createdBy: caller.membershipId,
				})
				.returning();
			if (!row) throw new Error("movement insert failed");
			const [sum] = await tx
				.select({ n: sql<string>`sum(${materialMovements.quantity})::text` })
				.from(materialMovements)
				.where(
					and(
						eq(materialMovements.spaceId, spaceId),
						eq(materialMovements.materialId, material.id),
					),
				);
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: kind === "used" ? "stock.used" : "stock.adjusted",
				target: `material:${material.id}`,
				summary: `${kind} ${signed} of material ${material.id} in space ${spaceId}`,
			});
			return {
				id: String(row.id),
				kind,
				materialId: String(material.id),
				spaceId: String(spaceId),
				quantity: row.quantity,
				onHand: sum?.n ?? "0",
				negative: Number(sum?.n ?? 0) < 0,
			};
		});
	};

	use = (
		caller: Caller,
		body: {
			spaceId?: string;
			materialId: string;
			quantity: string;
			note?: string;
		},
	) => this.move(caller, body, `-${body.quantity}`, "used", body.note);

	adjust = (
		caller: Caller,
		body: {
			spaceId?: string;
			materialId: string;
			quantity: string;
			reason: string;
		},
	) => {
		assertManager(caller);
		return this.move(caller, body, body.quantity, "adjusted", body.reason);
	};
}
