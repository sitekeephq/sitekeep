/** Tables for Docs depth (Sprint B): typed attribute definitions and their folder bindings. */
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { AttributeType, DocSearchParams, SavedSearchShareSubject } from "@sitekeep/shared";
import { files, fileVersions, folders, projects, users, works } from "./schema.js";

export const attributeDefinitions = pgTable(
  "attribute_definitions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<AttributeType>().notNull(),
    /** Allowed values of a list attribute, in display order. */
    options: jsonb("options").$type<string[]>().notNull().default([]),
    required: boolean("required").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("attribute_definitions_name").on(t.projectId, t.name)],
);

/** A definition bound to a folder applies to the folder and every subfolder. */
export const folderAttributeBindings = pgTable(
  "folder_attribute_bindings",
  {
    folderId: uuid("folder_id")
      .notNull()
      .references(() => folders.id, { onDelete: "cascade" }),
    definitionId: uuid("definition_id")
      .notNull()
      .references(() => attributeDefinitions.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.folderId, t.definitionId] }), index("folder_attribute_bindings_def_idx").on(t.definitionId)],
);

/**
 * Saved document searches (docs/features/DOCUMENT_SEARCH.md): personal by default; a project
 * administrator shares one with people, companies or the whole project. Only the search
 * parameters are stored: whoever runs it sees what their own permissions allow.
 */
export const savedSearches = pgTable(
  "saved_searches",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    params: jsonb("params").$type<DocSearchParams>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saved_searches_project_idx").on(t.projectId, t.ownerId)],
);

/** Who a saved search is shared with: a user, a company or the project (subject_id = project id). */
export const savedSearchShares = pgTable(
  "saved_search_shares",
  {
    searchId: uuid("search_id")
      .notNull()
      .references(() => savedSearches.id, { onDelete: "cascade" }),
    subjectType: text("subject_type").$type<SavedSearchShareSubject>().notNull(),
    subjectId: uuid("subject_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.searchId, t.subjectType, t.subjectId] }), index("saved_search_shares_subject_idx").on(t.subjectType, t.subjectId)],
);

/** A member's favourite files ("Favoriler" in Documents), personal. */
export const fileFavourites = pgTable(
  "file_favourites",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fileId: uuid("file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.fileId] }), index("file_favourites_project_idx").on(t.projectId, t.userId)],
);

/**
 * External links to documents (docs/features/DOCUMENT_SHARING.md): a person without an account opens a page with
 * the token in the address and downloads the listed versions. Only the SHA-256 of the token is stored (the token is
 * shown once, when the link is made), the optional password is stored hashed, and the link stops working at
 * `expires_at` or when it is revoked. An external transmittal is one link per recipient, all with the same
 * `group_id`, so "seen" and "downloaded" are known per recipient.
 */
export const shareLinks = pgTable(
  "share_links",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    groupId: uuid("group_id"),
    /** The Works transmittal record this external send belongs to (#207), when there is one. */
    workId: uuid("work_id").references(() => works.id, { onDelete: "set null" }),
    kind: text("kind").$type<"link" | "transmittal">().notNull().default("link"),
    title: text("title").notNull(),
    message: text("message"),
    recipientName: text("recipient_name"),
    recipientEmail: text("recipient_email"),
    tokenHash: text("token_hash").notNull(),
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    mailedAt: timestamp("mailed_at", { withTimezone: true }),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    seenCount: integer("seen_count").notNull().default(0),
    downloadCount: integer("download_count").notNull().default(0),
    lastDownloadAt: timestamp("last_download_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("share_links_token_hash").on(t.tokenHash),
    index("share_links_project_idx").on(t.projectId, t.createdAt),
    index("share_links_group_idx").on(t.groupId),
    index("share_links_work_idx").on(t.workId),
  ],
);

/** The file versions a link opens (a link never lists anything else). */
export const shareLinkItems = pgTable(
  "share_link_items",
  {
    linkId: uuid("link_id")
      .notNull()
      .references(() => shareLinks.id, { onDelete: "cascade" }),
    versionId: uuid("version_id")
      .notNull()
      .references(() => fileVersions.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.versionId] })],
);

/**
 * A project's security classes (ISO 19650-5, #279; docs/features/SECURITY_CLASSES.md). No rows =
 * the default list (Açık, Kurum İçi, Hassas, shared DEFAULT_SECURITY_CLASSES); the first save of
 * the list by a project administrator writes every row. Folders and files store the code.
 */
export const projectSecurityClasses = pgTable(
  "project_security_classes",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    /** Higher = more restricted. */
    rank: integer("rank").notNull(),
    hideFromOthers: boolean("hide_from_others").notNull().default(false),
    restrictDownload: boolean("restrict_download").notNull().default(false),
    restrictShare: boolean("restrict_share").notNull().default(false),
    restrictOutbound: boolean("restrict_outbound").notNull().default(false),
    watermark: boolean("watermark").notNull().default(false),
    logAccess: boolean("log_access").notNull().default(false),
    /** Project roles the restrictions do not hold back (project administrators always pass). */
    allowedRoleIds: jsonb("allowed_role_ids").$type<string[]>().notNull().default([]),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.code] }), uniqueIndex("project_security_classes_rank").on(t.projectId, t.rank)],
);
