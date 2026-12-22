import { and, eq, inArray, isNull } from "drizzle-orm";
import { getReader } from "@/db/postgres.db";
import { CodedForbiddenError, FieldError } from "@/errors";
import type { Caller } from "@/modules/membership/membership.service";
import { spaces } from "@/modules/space/space.model";
import { workspaces } from "@/modules/workspace/workspace.model";
import { STOCK_MESSAGES as M } from "./stock.message";
import { materials, suppliers } from "./stock.model";

export const isManager = (caller: Caller) =>
	caller.role === "head" || caller.role === "admin";

export const assertManager = (caller: Caller) => {
	if (!isManager(caller))
		throw new CodedForbiddenError(M.NOT_MANAGER, "NOT_MANAGER");
};

export const assertWritable = async (workspaceId: number) => {
	const [w] = await getReader()
		.select({ readOnly: workspaces.readOnly })
		.from(workspaces)
		.where(eq(workspaces.id, workspaceId));
	if (w?.readOnly)
		throw new CodedForbiddenError(M.READ_ONLY, "WORKSPACE_READ_ONLY");
};

/**
 * @info - The Space a write lands in. Staff and Heads write in their own Space and a body Space that differs
 * is a 403. An Admin has no Space and must name one that belongs to this Workspace (AC12).
 */
export const spaceFor = async (
	caller: Caller,
	asked?: string,
): Promise<number> => {
	if (caller.role !== "admin") {
		if (caller.spaceId === null) throw new FieldError({ space: M.NO_SPACE });
		if (asked && Number(asked) !== caller.spaceId)
			throw new CodedForbiddenError(M.OTHER_SPACE, "OTHER_SPACE");
		return caller.spaceId;
	}
	if (!asked) throw new FieldError({ spaceId: M.SPACE_REQUIRED });
	const [s] = await getReader()
		.select({ id: spaces.id })
		.from(spaces)
		.where(
			and(
				eq(spaces.id, Number(asked)),
				eq(spaces.workspaceId, caller.workspaceId),
			),
		);
	if (!s) throw new FieldError({ spaceId: M.SPACE_INVALID });
	return s.id;
};

/** @info - A read: Staff and Heads only reach their own Space, an Admin all of them. */
export const assertSpaceAccess = (caller: Caller, spaceId: number) => {
	if (caller.role !== "admin" && caller.spaceId !== spaceId)
		throw new CodedForbiddenError(M.OTHER_SPACE, "OTHER_SPACE");
};

/** @info - The Space filter for a list: forced to the caller's own unless they are an Admin. */
export const listSpace = (caller: Caller, asked?: string): number | null => {
	if (caller.role !== "admin") {
		if (asked && Number(asked) !== caller.spaceId)
			throw new CodedForbiddenError(M.OTHER_SPACE, "OTHER_SPACE");
		return caller.spaceId ?? -1;
	}
	return asked ? Number(asked) : null;
};

/** @info - Every id a body names must belong to this Workspace, or the answer is a field error, never someone else's data. */
export const checkSupplierAndMaterials = async (
	caller: Caller,
	body: { supplierId?: string; lines?: { materialId: string }[] },
) => {
	if (body.supplierId) {
		const [s] = await getReader()
			.select({ id: suppliers.id })
			.from(suppliers)
			.where(
				and(
					eq(suppliers.id, Number(body.supplierId)),
					eq(suppliers.workspaceId, caller.workspaceId),
					isNull(suppliers.archivedAt),
				),
			);
		if (!s) throw new FieldError({ supplierId: M.SUPPLIER_INVALID });
	}
	if (body.lines) {
		const ids = [...new Set(body.lines.map((l) => Number(l.materialId)))];
		const found = await getReader()
			.select({ id: materials.id })
			.from(materials)
			.where(
				and(
					inArray(materials.id, ids),
					eq(materials.workspaceId, caller.workspaceId),
					isNull(materials.archivedAt),
				),
			);
		if (found.length !== ids.length)
			throw new FieldError({ lines: M.MATERIAL_INVALID });
	}
};

export const poNumber = (n: number) => `PO-${String(n).padStart(4, "0")}`;
