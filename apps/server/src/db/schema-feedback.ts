/**
 * "Geri bildirim gönder" and the self-hosted usage count (#207 §11).
 *
 * feedback       one message from a user: text, the page, an optional screenshot (JPEG data URL, kept
 *                in this database only), read by system administrators.
 * usage_counts   page views and exits per day and page pattern ("projects/:id/issues"). No user, no
 *                project, no time of day: counts only. Written only while Gizlilik Merkezi → Kullanım
 *                Ölçümü is on (off by default).
 */
import { sql } from "drizzle-orm";
import { date, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./schema.js";

export const feedback = pgTable(
  "feedback",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    /** The page pattern the message was sent from ("projects/:id/issues"), never ids. */
    page: text("page").notNull(),
    message: text("message").notNull(),
    /** JPEG data URL, at most ~1.5 MB; null when none was attached. */
    screenshot: text("screenshot"),
    /** Browser and screen size, for reproducing ("Chrome 142 · 1280×720"). */
    client: text("client"),
    status: text("status").$type<"new" | "read" | "done">().notNull().default("new"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("feedback_created_idx").on(t.createdAt)],
);

export const usageCounts = pgTable(
  "usage_counts",
  {
    day: date("day").notNull(),
    page: text("page").notNull(),
    views: integer("views").notNull().default(0),
    /** Sessions whose last page this was (the tab closed or the app was left here). */
    exits: integer("exits").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.page] })],
);
