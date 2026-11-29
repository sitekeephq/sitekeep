/** Startup rename of the stored built-in label "Notlu Onaylandı" → "Şartlı Onaylandı" (28.11.2026). */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { WorkflowStep } from "@sitekeep/shared";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { reviewFiles, workEvents, workflowActions, workflowInstances, workflowTemplates, workRevisions } from "../../src/db/schema.js";
import { renameStepOptionLabels, upgradeOutcomeLabels } from "../../src/workflow/outcome-label-upgrade.js";

const OLD = "Notlu Onaylandı";
const NEW = "Şartlı Onaylandı";
const CUSTOM = "Notlarla Onaylandı (müşavir)";

let handle: DbHandle;
beforeAll(async () => {
  handle = await openDb("memory://");
});
afterAll(async () => {
  await handle.close();
});

const steps = (label: string, kind: "approved_with_comments" | "approved" = "approved_with_comments"): WorkflowStep[] =>
  [
    {
      name: "İnceleme",
      assignees: [],
      rule: "any",
      days: 0,
      outcomes: ["approved", kind],
      outcomeOptions: [
        { code: "approved", label: "Onaylandı", kind: "approved" },
        { code: "approved_with_comments", label, kind },
      ],
    },
  ] as unknown as WorkflowStep[];

describe("outcome label upgrade", () => {
  it("renames only exact built-in labels of approved_with_comments", () => {
    expect(renameStepOptionLabels(steps(OLD))![0]!.outcomeOptions![1]!.label).toBe(NEW);
    expect(renameStepOptionLabels(steps("Notlu onaylandı"))![0]!.outcomeOptions![1]!.label).toBe(NEW);
    expect(renameStepOptionLabels(steps("Notlu Onay"))![0]!.outcomeOptions![1]!.label).toBe("Şartlı Onay");
    expect(renameStepOptionLabels(steps(CUSTOM))).toBeNull();
    expect(renameStepOptionLabels(steps(OLD, "approved"))).toBeNull(); // another kind with the same words
  });

  it("updates stored rows, keeps custom labels and free text, and is idempotent", async () => {
    const db = handle.db;
    const ids = Array.from({ length: 12 }, () => randomUUID());
    const [p, u, w, rv, f, fv, fo, t1, t2, i1, i2, i3] = ids as [string, ...string[]];
    // Rows only; parents are not needed for a label upgrade, so foreign keys are off for the seed.
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.insert(workflowTemplates).values([
        { id: t1, projectId: p, kind: "review", name: "Varsayılan", steps: steps(OLD) },
        { id: t2, projectId: p, kind: "review", name: "Özel", steps: steps(CUSTOM) },
      ]);
      const snap = (s: WorkflowStep[]) => ({ templateId: null, name: "İnceleme", steps: s, finalOutcomes: {} });
      await tx.insert(workflowInstances).values([
        { id: i1, projectId: p, kind: "review", template: snap(steps(OLD)), subjectType: "work_revision", subjectId: randomUUID(), startedBy: u! },
        { id: i2, projectId: p, kind: "review", template: snap(steps(CUSTOM)), subjectType: "work_revision", subjectId: randomUUID(), startedBy: u! },
        { id: i3, projectId: p, kind: "review", template: snap(steps(OLD)), subjectType: "review", subjectId: randomUUID(), startedBy: u! },
      ]);
      await tx.insert(workRevisions).values([
        { workId: w!, rev: 0, status: "decided", submittedBy: u!, outcome: "approved_with_comments", outcomeCode: "approved_with_comments", outcomeLabel: OLD },
        { workId: w!, rev: 1, status: "decided", submittedBy: u!, outcome: "approved_with_comments", outcomeCode: "B", outcomeLabel: CUSTOM },
        { workId: w!, rev: 2, status: "decided", submittedBy: u!, outcome: "approved", outcomeCode: "approved", outcomeLabel: "Onaylandı" },
      ]);
      await tx.insert(reviewFiles).values([
        { reviewId: rv!, fileId: f!, fileVersionId: fv!, sourceFolderId: fo!, finalStatus: "approved_with_comments", finalLabel: OLD },
        { reviewId: rv!, fileId: f!, fileVersionId: randomUUID(), sourceFolderId: fo!, finalStatus: "approved_with_comments", finalLabel: CUSTOM },
      ]);
      await tx.insert(workflowActions).values([
        { instanceId: i1!, stepIndex: 0, kind: "submit", outcome: "approved_with_comments", comment: OLD, details: { code: "approved_with_comments", label: OLD, response: OLD } },
        { instanceId: i1!, stepIndex: 0, kind: "completed", details: { final: "approved_with_comments", code: "approved_with_comments", label: OLD } },
        { instanceId: i2!, stepIndex: 0, kind: "submit", outcome: "approved_with_comments", details: { code: "B", label: CUSTOM } },
      ]);
      await tx.insert(workEvents).values([
        { workId: w!, kind: "responded", message: OLD, details: { label: OLD, rev: 0 } },
        { workId: w!, kind: "decided", message: OLD, details: { rev: 0, outcome: "approved_with_comments", status: "notlu_onay" } },
        { workId: w!, kind: "decided", message: CUSTOM, details: { rev: 1, outcome: "approved_with_comments", status: "notlu_onay" } },
      ]);
    });

    expect(await upgradeOutcomeLabels(db)).toEqual({
      workRevisions: 1,
      reviewFiles: 1,
      workflowActions: 2,
      workEvents: 2,
      workflowTemplates: 1,
      workflowInstances: 2,
    });

    const revs = await db.select().from(workRevisions).where(eq(workRevisions.workId, w!));
    expect(revs.map((r) => r.outcomeLabel).sort()).toEqual(["Onaylandı", CUSTOM, NEW].sort());
    expect(revs.find((r) => r.rev === 0)).toMatchObject({ outcome: "approved_with_comments", outcomeCode: "approved_with_comments" });
    expect((await db.select().from(reviewFiles)).map((r) => r.finalLabel).sort()).toEqual([CUSTOM, NEW].sort());

    const actions = await db.select().from(workflowActions);
    const submit = actions.find((a) => a.kind === "submit" && a.instanceId === i1)!;
    expect(submit.details).toEqual({ code: "approved_with_comments", label: NEW, response: OLD }); // the response text stays
    expect(submit.comment).toBe(OLD); // comments are free text
    expect(actions.find((a) => a.kind === "completed")!.details).toMatchObject({ final: "approved_with_comments", label: NEW });
    expect(actions.find((a) => a.instanceId === i2)!.details).toMatchObject({ label: CUSTOM });

    const events = await db.select().from(workEvents).where(eq(workEvents.workId, w!));
    const responded = events.find((e) => e.kind === "responded")!;
    expect(responded.message).toBe(OLD); // the reviewer's comment
    expect(responded.details).toMatchObject({ label: NEW });
    expect(events.filter((e) => e.kind === "decided").map((e) => e.message).sort()).toEqual([CUSTOM, NEW].sort());
    expect(events.find((e) => e.kind === "decided" && e.message === NEW)!.details).toMatchObject({ status: "notlu_onay" }); // keys stay

    const tpl = new Map((await db.select().from(workflowTemplates)).map((r) => [r.id, r.steps[0]!.outcomeOptions![1]!]));
    expect(tpl.get(t1!)).toEqual({ code: "approved_with_comments", label: NEW, kind: "approved_with_comments" });
    expect(tpl.get(t2!)!.label).toBe(CUSTOM);
    const inst = new Map((await db.select().from(workflowInstances)).map((r) => [r.id, r.template.steps[0]!.outcomeOptions![1]!.label]));
    expect([inst.get(i1!), inst.get(i2!), inst.get(i3!)]).toEqual([NEW, CUSTOM, NEW]);

    // Second run: nothing left to change.
    expect(Object.values(await upgradeOutcomeLabels(db)).every((n) => n === 0)).toBe(true);
  });
});
