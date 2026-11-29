/**
 * "Geri bildirim gönder" and the self-hosted usage count (#207 §11; db/schema-feedback.ts).
 *
 *   POST /feedback                       any signed-in user: text, page pattern, optional screenshot
 *   GET  /admin/feedback                 system administrators: the list (no screenshots)
 *   GET  /admin/feedback/:id/screenshot  the screenshot as an image
 *   PATCH/DELETE /admin/feedback/:id     mark read / done, delete
 *   GET  /usage/enabled                  whether the browser should count (Gizlilik Merkezi switch)
 *   POST /usage                          page views and exits since the last send, counted per day
 *   GET  /admin/usage?days=30            views and exits per page
 *
 * Nothing here leaves the server. Usage rows carry no user, project or time of day; page patterns are
 * checked so an id or a search text cannot be stored.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { FeedbackDto, UsageReportDto } from "@sitekeep/shared";
import type { AppDeps } from "../app/deps.js";
import { badRequest, forbidden, notFound, HttpError } from "../core/platform/http.js";
import type { Db } from "../db/index.js";
import { feedback, usageCounts, users } from "../db/schema.js";
import { msg } from "../i18n/index.js";
import { privacyState } from "../privacy/settings.js";
import { notify } from "../workflow/service.js";

/** "projects/:id/issues", "home", "administration": lowercase words (no digits, so no ids), ":id" and slashes. */
export const PAGE_PATTERN = /^[a-z-]+(\/(:id|[a-z-]+)){0,5}$/;
const SCREENSHOT = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_SCREENSHOT = 2_000_000;
const PER_HOUR = 20;

function requireAdmin(req: FastifyRequest) {
  if (!req.user?.isAdmin) throw forbidden(msg("privacy:feedback.adminOnly"));
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function recordUsage(db: Db, views: Record<string, number>, exits: Record<string, number>, day = today()): Promise<number> {
  const pages = new Set([...Object.keys(views), ...Object.keys(exits)].filter((p) => PAGE_PATTERN.test(p)));
  for (const page of pages) {
    const v = Math.max(0, Math.min(1000, Math.round(views[page] ?? 0)));
    const x = Math.max(0, Math.min(1000, Math.round(exits[page] ?? 0)));
    if (!v && !x) continue;
    await db
      .insert(usageCounts)
      .values({ day, page, views: v, exits: x })
      .onConflictDoUpdate({
        target: [usageCounts.day, usageCounts.page],
        set: { views: sql`${usageCounts.views} + ${v}`, exits: sql`${usageCounts.exits} + ${x}` },
      });
  }
  return pages.size;
}

export async function feedbackRoutes(api: FastifyInstance, { db }: AppDeps) {
  api.post("/feedback", async (req) => {
    const body = z
      .object({
        message: z.string().trim().min(1).max(4000),
        page: z.string().max(200).regex(PAGE_PATTERN),
        screenshot: z.string().max(MAX_SCREENSHOT).regex(SCREENSHOT).nullable().optional(),
        client: z.string().trim().max(200).nullable().optional(),
      })
      .parse(req.body);
    const userId = req.user!.id;
    const since = new Date(Date.now() - 3600_000);
    const [recent] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(feedback)
      .where(and(eq(feedback.userId, userId), gte(feedback.createdAt, since)));
    if ((recent?.n ?? 0) >= PER_HOUR) throw new HttpError(429, "feedback_rate", msg("privacy:feedback.tooMany"));
    const [row] = await db
      .insert(feedback)
      .values({ userId, page: body.page, message: body.message, screenshot: body.screenshot ?? null, client: body.client ?? null })
      .returning({ id: feedback.id });
    const id = row!.id;
    const admins = await db.select({ id: users.id }).from(users).where(eq(users.isAdmin, true));
    await notify(
      db,
      admins.map((a) => a.id).filter((id) => id !== userId),
      {
        projectId: null,
        kind: "feedback",
        title: msg("privacy:feedback.notifyTitle", { name: req.user!.name || req.user!.email }),
        body: body.message.slice(0, 300),
        link: `/administration?tab=feedback&id=${id}`,
        actorId: userId,
      },
    );
    return { id };
  });

  api.get("/admin/feedback", async (req): Promise<FeedbackDto[]> => {
    requireAdmin(req);
    const rows = await db
      .select({
        id: feedback.id,
        page: feedback.page,
        message: feedback.message,
        client: feedback.client,
        status: feedback.status,
        createdAt: feedback.createdAt,
        hasScreenshot: sql<boolean>`${feedback.screenshot} is not null`,
        userName: users.name,
        userEmail: users.email,
      })
      .from(feedback)
      .leftJoin(users, eq(users.id, feedback.userId))
      .orderBy(desc(feedback.createdAt))
      .limit(500);
    return rows.map((r) => ({ ...r, hasScreenshot: !!r.hasScreenshot, createdAt: r.createdAt.toISOString() }));
  });

  api.get<{ Params: { id: string } }>("/admin/feedback/:id/screenshot", async (req, reply) => {
    requireAdmin(req);
    const id = z.string().uuid().parse(req.params.id);
    const [row] = await db.select({ screenshot: feedback.screenshot }).from(feedback).where(eq(feedback.id, id));
    if (!row?.screenshot) throw notFound(msg("privacy:feedback.entity"));
    const [, type, data] = /^data:([^;]+);base64,(.*)$/.exec(row.screenshot) ?? [];
    if (!type || !data) throw notFound(msg("privacy:feedback.entity"));
    reply.header("content-type", type).header("cache-control", "private, no-store");
    return reply.send(Buffer.from(data, "base64"));
  });

  api.patch<{ Params: { id: string } }>("/admin/feedback/:id", async (req) => {
    requireAdmin(req);
    const id = z.string().uuid().parse(req.params.id);
    const { status } = z.object({ status: z.enum(["new", "read", "done"]) }).parse(req.body);
    const [row] = await db.update(feedback).set({ status }).where(eq(feedback.id, id)).returning({ id: feedback.id });
    if (!row) throw notFound(msg("privacy:feedback.entity"));
    return { ok: true };
  });

  api.delete<{ Params: { id: string } }>("/admin/feedback/:id", async (req) => {
    requireAdmin(req);
    const id = z.string().uuid().parse(req.params.id);
    await db.delete(feedback).where(eq(feedback.id, id));
    return { ok: true };
  });

  api.get("/usage/enabled", async () => ({ on: privacyState().settings.usageMetrics }));

  api.post("/usage", async (req, reply) => {
    const body = z
      .object({
        views: z.record(z.string().max(120), z.number().int().min(0).max(1000)).default({}),
        exits: z.record(z.string().max(120), z.number().int().min(0).max(1000)).default({}),
      })
      .parse(req.body);
    if (Object.keys(body.views).length + Object.keys(body.exits).length > 100) throw badRequest(msg("privacy:feedback.tooManyPages"));
    if (privacyState().settings.usageMetrics) await recordUsage(db, body.views, body.exits);
    return reply.code(204).send();
  });

  api.get<{ Querystring: { days?: string } }>("/admin/usage", async (req): Promise<UsageReportDto> => {
    requireAdmin(req);
    const days = Math.max(1, Math.min(365, Number(req.query.days) || 30));
    const from = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const pages = await db
      .select({ page: usageCounts.page, views: sql<number>`sum(${usageCounts.views})::int`, exits: sql<number>`sum(${usageCounts.exits})::int` })
      .from(usageCounts)
      .where(gte(usageCounts.day, from))
      .groupBy(usageCounts.page)
      .orderBy(desc(sql`sum(${usageCounts.views})`));
    const daily = await db
      .select({ day: usageCounts.day, views: sql<number>`sum(${usageCounts.views})::int` })
      .from(usageCounts)
      .where(gte(usageCounts.day, from))
      .groupBy(usageCounts.day)
      .orderBy(usageCounts.day);
    return { days, on: privacyState().settings.usageMetrics, pages, daily: daily.map((d) => ({ day: String(d.day), views: d.views })) };
  });
}
