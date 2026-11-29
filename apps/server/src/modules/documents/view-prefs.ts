import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DocumentsViewPrefs } from "@sitekeep/shared";
import type { AppDeps } from "../../app/deps.js";
import { users } from "../../db/schema.js";

const EMPTY: DocumentsViewPrefs = { hidden: [], widths: {} };

const body = z.object({
  hidden: z.array(z.string().trim().min(1).max(80)).max(80),
  widths: z.record(z.string().min(1).max(80), z.number().int().min(40).max(1600)).refine((w) => Object.keys(w).length <= 120),
});

/** GET / PUT /me/documents-view: the document list's column choice and widths, remembered per user (users.prefs). */
export async function documentsViewRoutes(api: FastifyInstance, { db }: AppDeps): Promise<void> {
  api.get("/me/documents-view", async (req): Promise<DocumentsViewPrefs> => {
    const [row] = await db.select({ prefs: users.prefs }).from(users).where(eq(users.id, req.user!.id));
    return row?.prefs?.documentsView ?? EMPTY;
  });

  api.put("/me/documents-view", async (req): Promise<DocumentsViewPrefs> => {
    const next = body.parse(req.body);
    const [row] = await db.select({ prefs: users.prefs }).from(users).where(eq(users.id, req.user!.id));
    await db
      .update(users)
      .set({ prefs: { ...(row?.prefs ?? {}), documentsView: { hidden: [...new Set(next.hidden)], widths: next.widths } } })
      .where(eq(users.id, req.user!.id));
    return next;
  });
}
