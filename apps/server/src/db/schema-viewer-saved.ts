/**
 * Saved viewer views and selection sets of the 3D viewer (#207, packages/shared viewer-saved.ts):
 * per project, shared privately, with the project or with chosen roles / firms.
 */
import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { IssueViewpoint, ViewerShareVisibility } from "@sitekeep/shared";
import { projects, users } from "./schema.js";

export const viewerSavedViews = pgTable(
  "viewer_saved_views",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Same shape as issues.viewpoint (camera, visibility, colours, sections, selection, snapshot). */
    viewpoint: jsonb("viewpoint").$type<IssueViewpoint>().notNull(),
    /** viewpoint.fileVersionIds, kept for the visibility check. */
    versionIds: jsonb("version_ids").$type<string[]>().notNull(),
    visibility: text("visibility").$type<ViewerShareVisibility>().notNull().default("private"),
    roleIds: jsonb("role_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    companyIds: jsonb("company_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("viewer_saved_views_project_idx").on(t.projectId, t.createdAt)],
);

export const viewerSelectionSets = pgTable(
  "viewer_selection_sets",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** IFC GlobalIds. */
    guids: jsonb("guids").$type<string[]>().notNull(),
    /** Model versions loaded when the set was made (information; GlobalIds work across versions). */
    versionIds: jsonb("version_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    visibility: text("visibility").$type<ViewerShareVisibility>().notNull().default("private"),
    roleIds: jsonb("role_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    companyIds: jsonb("company_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("viewer_selection_sets_project_idx").on(t.projectId, t.createdAt)],
);
