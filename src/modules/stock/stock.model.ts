import {
	index,
	integer,
	numeric,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { memberships } from "@/modules/membership/membership.model";
import { spaces } from "@/modules/space/space.model";
import { workspaces } from "@/modules/workspace/workspace.model";

const instant = (name: string) =>
	timestamp(name, { withTimezone: true, mode: "date" });
const ws = () =>
	integer("workspace_id")
		.notNull()
		.references(() => workspaces.id);
/* @info - Quantities are numeric(14,3) and travel as strings, so 0.1 + 0.2 never drifts. Mirrors 0011_materials_orders.sql, the SQL is what runs. */
const qty = (name: string) => numeric(name, { precision: 14, scale: 3 });

export const materials = pgTable("materials", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	workspaceId: ws(),
	name: text("name").notNull(),
	unit: text("unit").notNull(),
	sku: text("sku"),
	archivedAt: instant("archived_at"),
	createdAt: instant("created_at").defaultNow().notNull(),
});

export const suppliers = pgTable("suppliers", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	workspaceId: ws(),
	name: text("name").notNull(),
	email: text("email"),
	phone: text("phone"),
	archivedAt: instant("archived_at"),
	createdAt: instant("created_at").defaultNow().notNull(),
});

export type OrderStatus =
	| "draft"
	| "submitted"
	| "approved"
	| "sent"
	| "received"
	| "cancelled";

export const purchaseOrders = pgTable(
	"purchase_orders",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		workspaceId: ws(),
		spaceId: integer("space_id")
			.notNull()
			.references(() => spaces.id),
		supplierId: integer("supplier_id")
			.notNull()
			.references(() => suppliers.id),
		number: integer("number").notNull(),
		status: text("status").$type<OrderStatus>().default("draft").notNull(),
		note: text("note"),
		reason: text("reason"),
		requestedBy: integer("requested_by")
			.notNull()
			.references(() => memberships.id),
		approvedBy: integer("approved_by").references(() => memberships.id),
		approvedAt: instant("approved_at"),
		sentBy: integer("sent_by").references(() => memberships.id),
		sentAt: instant("sent_at"),
		createdAt: instant("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("purchase_orders_list").on(t.workspaceId, t.spaceId, t.createdAt),
	],
);

export const purchaseOrderLines = pgTable("purchase_order_lines", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	orderId: integer("order_id")
		.notNull()
		.references(() => purchaseOrders.id),
	materialId: integer("material_id")
		.notNull()
		.references(() => materials.id),
	quantity: qty("quantity").notNull(),
	received: qty("received").default("0").notNull(),
});

export type DeliveryStatus = "draft" | "received" | "disputed";

export const deliveryNotes = pgTable(
	"delivery_notes",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		workspaceId: ws(),
		spaceId: integer("space_id")
			.notNull()
			.references(() => spaces.id),
		supplierId: integer("supplier_id")
			.notNull()
			.references(() => suppliers.id),
		orderId: integer("order_id").references(() => purchaseOrders.id),
		ref: text("ref"),
		status: text("status").$type<DeliveryStatus>().default("draft").notNull(),
		photoKeys: text("photo_keys").array().default([]).notNull(),
		note: text("note"),
		disputeReason: text("dispute_reason"),
		createdBy: integer("created_by")
			.notNull()
			.references(() => memberships.id),
		receivedBy: integer("received_by").references(() => memberships.id),
		receivedAt: instant("received_at"),
		createdAt: instant("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("delivery_notes_list").on(t.workspaceId, t.spaceId, t.createdAt),
	],
);

export const deliveryNoteLines = pgTable("delivery_note_lines", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	deliveryNoteId: integer("delivery_note_id")
		.notNull()
		.references(() => deliveryNotes.id),
	materialId: integer("material_id")
		.notNull()
		.references(() => materials.id),
	quantity: qty("quantity").notNull(),
});

export const materialMovements = pgTable(
	"material_movements",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		workspaceId: ws(),
		spaceId: integer("space_id")
			.notNull()
			.references(() => spaces.id),
		materialId: integer("material_id")
			.notNull()
			.references(() => materials.id),
		kind: text("kind").$type<"received" | "used" | "adjusted">().notNull(),
		/** @info - Signed: received is positive, used is negative, an adjustment is either. On hand is the sum. */
		quantity: qty("quantity").notNull(),
		deliveryNoteId: integer("delivery_note_id").references(
			() => deliveryNotes.id,
		),
		reason: text("reason"),
		createdBy: integer("created_by")
			.notNull()
			.references(() => memberships.id),
		createdAt: instant("created_at").defaultNow().notNull(),
	},
	(t) => [index("movements_stock").on(t.workspaceId, t.spaceId, t.materialId)],
);

export const orderCounters = pgTable("order_counters", {
	workspaceId: integer("workspace_id")
		.primaryKey()
		.references(() => workspaces.id),
	lastNumber: integer("last_number").default(0).notNull(),
});
