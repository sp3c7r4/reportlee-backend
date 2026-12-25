import {
	doublePrecision,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { memberships } from "@/modules/membership/membership.model";
import { spaces } from "@/modules/space/space.model";
import { workspaces } from "@/modules/workspace/workspace.model";

const instant = (name: string) =>
	timestamp(name, { withTimezone: true, mode: "date" });

/** @info - Mirrors 0009_attendance.sql. The SQL file is what runs. One row is one shift. */
export const attendanceRecords = pgTable(
	"attendance_records",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		workspaceId: integer("workspace_id")
			.notNull()
			.references(() => workspaces.id),
		membershipId: integer("membership_id")
			.notNull()
			.references(() => memberships.id),
		spaceId: integer("space_id")
			.notNull()
			.references(() => spaces.id),
		checkInAt: instant("check_in_at").defaultNow().notNull(),
		checkInPhotoKey: text("check_in_photo_key").notNull(),
		checkInLat: doublePrecision("check_in_lat"),
		checkInLng: doublePrecision("check_in_lng"),
		checkInAccuracy: doublePrecision("check_in_accuracy"),
		checkOutAt: instant("check_out_at"),
		checkOutPhotoKey: text("check_out_photo_key"),
		checkOutLat: doublePrecision("check_out_lat"),
		checkOutLng: doublePrecision("check_out_lng"),
		checkOutAccuracy: doublePrecision("check_out_accuracy"),
		flags: text("flags").array().notNull().default([]),
		createdAt: instant("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("attendance_space_day").on(t.workspaceId, t.spaceId, t.checkInAt),
		index("attendance_member_day").on(t.membershipId, t.checkInAt),
	],
);
export type AttendanceRecordRow = typeof attendanceRecords.$inferSelect;

export type ShiftTimes = { checkInAt: string; checkOutAt: string | null };

/** @info - Mirrors 0012_attendance_corrections.sql. Append only: nothing updates or deletes a row. */
export const attendanceCorrections = pgTable(
	"attendance_corrections",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		workspaceId: integer("workspace_id")
			.notNull()
			.references(() => workspaces.id),
		recordId: integer("record_id")
			.notNull()
			.references(() => attendanceRecords.id),
		actorMembershipId: integer("actor_membership_id")
			.notNull()
			.references(() => memberships.id),
		reason: text("reason").notNull(),
		before: jsonb("before").$type<ShiftTimes>().notNull(),
		after: jsonb("after").$type<ShiftTimes>().notNull(),
		createdAt: instant("created_at").defaultNow().notNull(),
	},
	(t) => [index("attendance_corrections_record").on(t.recordId, t.id)],
);
