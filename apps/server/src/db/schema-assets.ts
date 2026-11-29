/** Assets register (#207 P3; packages/shared assets/assets.ts). */
import { sql } from "drizzle-orm";
import { date, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { AssetStatus } from "@sitekeep/shared";
import { projects, users } from "./schema.js";
import { locations } from "./schema-locations.js";

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    category: text("category"),
    status: text("status").$type<AssetStatus>().notNull().default("planned"),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    modelGuid: text("model_guid"),
    manufacturer: text("manufacturer"),
    modelNo: text("model_no"),
    serialNo: text("serial_no"),
    installedOn: date("installed_on"),
    warrantyUntil: date("warranty_until"),
    notes: text("notes"),
    documentFileIds: jsonb("document_file_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("assets_project_code_idx").on(t.projectId, t.code), index("assets_project_idx").on(t.projectId, t.createdAt)],
);
