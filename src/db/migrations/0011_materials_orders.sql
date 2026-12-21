CREATE TABLE IF NOT EXISTS "materials" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"workspace_id" integer NOT NULL REFERENCES "workspaces"("id"),
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"sku" text,
	"archived_at" timestamptz,
	"created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "materials_name" ON "materials" ("workspace_id", lower("name")) WHERE "archived_at" IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "suppliers" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"workspace_id" integer NOT NULL REFERENCES "workspaces"("id"),
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"archived_at" timestamptz,
	"created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suppliers_ws" ON "suppliers" ("workspace_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "purchase_orders" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"workspace_id" integer NOT NULL REFERENCES "workspaces"("id"),
	"space_id" integer NOT NULL REFERENCES "spaces"("id"),
	"supplier_id" integer NOT NULL REFERENCES "suppliers"("id"),
	"number" integer NOT NULL,
	"status" text NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft', 'submitted', 'approved', 'sent', 'received', 'cancelled')),
	"note" text,
	"reason" text,
	"requested_by" integer NOT NULL REFERENCES "memberships"("id"),
	"approved_by" integer REFERENCES "memberships"("id"),
	"approved_at" timestamptz,
	"sent_by" integer REFERENCES "memberships"("id"),
	"sent_at" timestamptz,
	"created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_number" ON "purchase_orders" ("workspace_id", "number");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_orders_list" ON "purchase_orders" ("workspace_id", "space_id", "created_at" DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "purchase_order_lines" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"order_id" integer NOT NULL REFERENCES "purchase_orders"("id"),
	"material_id" integer NOT NULL REFERENCES "materials"("id"),
	"quantity" numeric(14,3) NOT NULL CHECK ("quantity" > 0),
	"received" numeric(14,3) NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_order_lines_order" ON "purchase_order_lines" ("order_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "delivery_notes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"workspace_id" integer NOT NULL REFERENCES "workspaces"("id"),
	"space_id" integer NOT NULL REFERENCES "spaces"("id"),
	"supplier_id" integer NOT NULL REFERENCES "suppliers"("id"),
	"order_id" integer REFERENCES "purchase_orders"("id"),
	"ref" text,
	"status" text NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft', 'received', 'disputed')),
	"photo_keys" text[] NOT NULL DEFAULT '{}',
	"note" text,
	"dispute_reason" text,
	"created_by" integer NOT NULL REFERENCES "memberships"("id"),
	"received_by" integer REFERENCES "memberships"("id"),
	"received_at" timestamptz,
	"created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "delivery_notes_list" ON "delivery_notes" ("workspace_id", "space_id", "created_at" DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "delivery_note_lines" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"delivery_note_id" integer NOT NULL REFERENCES "delivery_notes"("id"),
	"material_id" integer NOT NULL REFERENCES "materials"("id"),
	"quantity" numeric(14,3) NOT NULL CHECK ("quantity" > 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "delivery_note_lines_note" ON "delivery_note_lines" ("delivery_note_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "material_movements" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"workspace_id" integer NOT NULL REFERENCES "workspaces"("id"),
	"space_id" integer NOT NULL REFERENCES "spaces"("id"),
	"material_id" integer NOT NULL REFERENCES "materials"("id"),
	"kind" text NOT NULL CHECK ("kind" IN ('received', 'used', 'adjusted')),
	"quantity" numeric(14,3) NOT NULL,
	"delivery_note_id" integer REFERENCES "delivery_notes"("id"),
	"reason" text,
	"created_by" integer NOT NULL REFERENCES "memberships"("id"),
	"created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "movements_stock" ON "material_movements" ("workspace_id", "space_id", "material_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "order_counters" (
	"workspace_id" integer PRIMARY KEY REFERENCES "workspaces"("id"),
	"last_number" integer NOT NULL DEFAULT 0
);
