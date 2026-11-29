/**
 * Workflow of works (iş akışlı işler: RFI, submittal, generic works with a template): submit,
 * respond, revise, cancel, and the "otomatik transmittal" listener. Manage adds its categories'
 * builders (packages, meetings, registers) in its own package.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ResolvedDeps } from "../../app/deps.js";
import { isUuid, projectAccess } from "../../core/security/access.js";
import { eq } from "drizzle-orm";
import { workPeople } from "@sitekeep/shared";
import { audit } from "../../core/platform/audit.js";
import { badRequest, notFound } from "../../core/platform/http.js";
import { works } from "../../db/schema.js";
import { notify } from "../../workflow/service.js";
import { peopleDataOf } from "./work-items.js";
import { msg } from "../../i18n/index.js";
import { onWorkflowEvent } from "../../workflow/service.js";
import { addEvent, loadVisibleWork, requireEdit, workLink } from "../service.js";
import { cancelWork, respondWork, reviseWork, submitWork, workAutoTransmittalListener } from "../workflow.js";

export async function workFlowRoutes(api: FastifyInstance, deps: ResolvedDeps) {
  const { db, storage } = deps;
  const off = onWorkflowEvent(db, workAutoTransmittalListener({ db, storage }));
  api.addHook("onClose", async () => off());

  async function load(pid: string, wid: string, user: NonNullable<Parameters<typeof projectAccess>[2]>) {
    const a = await projectAccess(db, pid, user);
    if (!isUuid(wid)) throw notFound(msg("works:entities.work"));
    const { work, type } = await loadVisibleWork(db, a, wid);
    return { a, work, type };
  }

  // ---- Workflow ---------------------------------------------------------------------------------

  api.post<{ Params: { pid: string; wid: string } }>("/projects/:pid/works/:wid/submit", async (req) => {
    const { a, work, type } = await load(req.params.pid, req.params.wid, req.user!);
    const body = z.object({ comment: z.string().trim().max(5000).nullish() }).parse(req.body ?? {});
    await submitWork(db, a, work, type, body.comment || null);
    return { id: work.id };
  });

  api.post<{ Params: { pid: string; wid: string } }>("/projects/:pid/works/:wid/respond", async (req) => {
    const { a, work, type } = await load(req.params.pid, req.params.wid, req.user!);
    const body = z
      .object({
        outcome: z.string().min(1).max(60),
        comment: z.string().trim().max(10000).nullish(),
        response: z.string().trim().max(20000).nullish(),
        /** The step the answer is for: refused when it has moved on meanwhile (first answer wins). */
        stepIndex: z.number().int().min(0).optional(),
      })
      .parse(req.body);
    await respondWork(db, a, work, type, body);
    return { id: work.id };
  });

  /** Co-reviewers and watchers of an RFI / submittal: set by those who may edit the work. */
  api.put<{ Params: { pid: string; wid: string } }>("/projects/:pid/works/:wid/people", async (req) => {
    const { a, work, type } = await load(req.params.pid, req.params.wid, req.user!);
    requireEdit(work, a);
    const body = z.object({ coReviewerIds: z.array(z.string().uuid()).max(50), watcherIds: z.array(z.string().uuid()).max(50) }).parse(req.body);
    const data = await peopleDataOf(db, a.project.id, type, body.coReviewerIds, body.watcherIds);
    const before = workPeople(work.data);
    const next = data ?? { coReviewerIds: [], watcherIds: [] };
    if (!data && type.category !== "rfi" && type.category !== "submittal") throw badRequest(msg("works:errors.peopleOnlyRfiSubmittal"));
    const [updated] = await db.update(works).set({ data: { ...work.data, ...next }, updatedAt: new Date() }).where(eq(works.id, work.id)).returning();
    const added = [...(next.coReviewerIds as string[]), ...(next.watcherIds as string[])].filter(
      (u) => !before.coReviewerIds.includes(u) && !before.watcherIds.includes(u) && u !== a.user.id,
    );
    await addEvent(db, work.id, "updated", a.user.id, null, { changed: ["coReviewers", "watchers"] });
    await audit(db, { projectId: a.project.id, userId: a.user.id, action: "work.people_changed", targetType: "work", targetId: work.id, details: { number: work.number, ...next } });
    if (added.length && work.status !== "taslak")
      await notify(db, [...new Set(added)], {
        projectId: a.project.id,
        kind: "work.info",
        title: msg("works:notifications.infoSubmitted", { number: work.number, title: work.title }),
        link: workLink(a.project.id, work.id),
        actorId: a.user.id,
      });
    return { id: updated!.id, ...workPeople(updated!.data) };
  });

  api.post<{ Params: { pid: string; wid: string } }>("/projects/:pid/works/:wid/revise", async (req) => {
    const { a, work, type } = await load(req.params.pid, req.params.wid, req.user!);
    // resubmit: send Rev+1 straight back into the same review (#207); default = the type's setting.
    const body = z.object({ resubmit: z.boolean().optional(), comment: z.string().trim().max(5000).nullish() }).parse(req.body ?? {});
    const resubmit = body.resubmit ?? !!type.settings.autoResubmit;
    const revised = await reviseWork(db, a, work, type);
    // The revision stands even when sending it fails (e.g. the flow template was removed): the
    // answer says so and the draft can be sent by hand.
    let resubmitError: string | null = null;
    if (resubmit) {
      try {
        await submitWork(db, a, revised, type, body.comment || null);
      } catch (err) {
        resubmitError = err instanceof Error ? err.message : String(err);
      }
    }
    await audit(db, {
      projectId: a.project.id,
      userId: a.user.id,
      action: "work.revised",
      targetType: "work",
      targetId: work.id,
      details: { number: work.number, rev: (revised.data as { rev?: number }).rev ?? null, resubmitted: resubmit && !resubmitError },
    });
    return { id: work.id, resubmitted: resubmit && !resubmitError, resubmitError };
  });

  api.post<{ Params: { pid: string; wid: string } }>("/projects/:pid/works/:wid/cancel", async (req) => {
    const { a, work, type } = await load(req.params.pid, req.params.wid, req.user!);
    const body = z.object({ comment: z.string().trim().max(5000).nullish() }).parse(req.body ?? {});
    await cancelWork(db, a, work, type, body.comment || null);
    return { id: work.id };
  });
}
