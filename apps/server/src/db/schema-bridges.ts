/** Bridges between projects (#207 P3; packages/shared platform/bridges.ts). */
import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { BridgeKind } from "@sitekeep/shared";
import { projects, users } from "./schema.js";

export const projectBridges = pgTable(
  "project_bridges",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    sourceProjectId: uuid("source_project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    targetProjectId: uuid("target_project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").$type<BridgeKind>().notNull(),
    /** Folder id or issue id in the source project. */
    sourceId: uuid("source_id").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id),
  },
  (t) => [index("project_bridges_target_idx").on(t.targetProjectId), index("project_bridges_source_idx").on(t.sourceProjectId)],
);
