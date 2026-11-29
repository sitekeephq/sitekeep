/**
 * BCF (docs/features/BCF.md): viewpoints after an issue's first one and related topics. The first viewpoint
 * stays in issues.viewpoint, so every screen that shows one viewpoint keeps working.
 */
import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { IssueViewpoint } from "@sitekeep/shared";
import { issues, projects, users } from "./schema.js";

/** Further viewpoints of an issue (BCF topics may have several), in BCF index order. */
export const issueViewpoints = pgTable(
  "issue_viewpoints",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    /** BCF viewpoint GUID (also viewpoint.guid). */
    guid: text("guid").notNull(),
    /** Sort order after the primary viewpoint (1, 2, …). */
    idx: integer("idx").notNull().default(1),
    /** Same shape as issues.viewpoint, snapshot (data URL) included. */
    viewpoint: jsonb("viewpoint").$type<IssueViewpoint>().notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("issue_viewpoints_guid").on(t.issueId, t.guid), index("issue_viewpoints_issue_idx").on(t.issueId, t.idx)],
);

/**
 * BCF related topics, by topic GUID: the related topic may not be in this project (yet); the GUID
 * resolves to an issue through issues.guid when it is.
 */
export const issueRelatedTopics = pgTable(
  "issue_related_topics",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    relatedGuid: text("related_guid").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.relatedGuid] })],
);

/** People who follow an issue (watchers): notified on comments and status changes. */
export const issueWatchers = pgTable(
  "issue_watchers",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    addedBy: uuid("added_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.userId] })],
);

/** Photos taken or attached on an issue (camera on the phone); bytes live in object storage. */
export const issuePhotos = pgTable(
  "issue_photos",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    storageKey: text("storage_key").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("issue_photos_issue_idx").on(t.issueId)],
);

/**
 * Tags of project photos (Fotoğraflar, #207): issue photos ("issue:<photo id>") and image files
 * ("file:<file id>"), free text, filterable.
 */
export const photoTags = pgTable(
  "photo_tags",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    photoKey: text("photo_key").notNull(),
    tag: text("tag").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.photoKey, t.tag] }), index("photo_tags_project_tag_idx").on(t.projectId, t.tag)],
);
