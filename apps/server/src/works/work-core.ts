import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  ALL_BUILT_IN_WORK_TYPES,
  BUILT_IN_WORK_TYPE_OLD_NAMES,
  SEEDED_COVER_FOLDER_OLD_NAMES,
  SEEDED_FOLDER_NAMES,
  WORK_STATUS,
  canEditWork,
  canSeeWork,
  defaultStatuses,
  isSeededDefaultLabel,
  localizedWorkType,
  numberingScope,
  renderWorkNumber,
  shownOutcomeLabel,
  type WorkEventKind,
  type WorkFieldDef,
  type WorkStatusDef,
  type WorkSummaryDto,
  type WorkTypeDto,
  type WorkViewer,
  projectPath,
} from "@sitekeep/shared";
import type { ProjectAccess } from "../core/security/access.js";
import { badRequest, conflict, forbidden, notFound } from "../core/platform/http.js";
import { DEFAULT_LANGUAGE, currentLanguage, isMsg, msg, render, renderStored, type Msg } from "../i18n/index.js";
import type { Storage } from "../core/platform/storage.js";
import type { Db } from "../db/index.js";
import {
  companies,
  projectMembers,
  projectSlots,
  workCounters,
  workEvents,
  workTypes,
  works,
} from "../db/schema.js";
import { participantWorkIds } from "./participants.js";

export type TypeRow = typeof workTypes.$inferSelect;
export type WorkRow = typeof works.$inferSelect;

export interface WorksCtx {
  db: Db;
  storage: Storage;
}

// Built-in folder names (data, found by name; shown translated: shownFolderName).
export const COVER_FOLDER_NAME = SEEDED_FOLDER_NAMES.covers;
export const COVER_FOLDER_OLD_NAMES = SEEDED_COVER_FOLDER_OLD_NAMES;
export const LETTER_FOLDER_NAME = SEEDED_FOLDER_NAMES.letters;
export const INTAKE_FOLDER_NAME = SEEDED_FOLDER_NAMES.intake;

export function workLink(projectId: string, workId: string) {
  return projectPath(projectId, `works/${workId}`);
}

/**
 * Earlier default field / status labels of built-in types (`f:key` / `s:key`) for projects seeded
 * before `settings.seededLabels` existed. "Notlu Onaylandı" became "Şartlı Onaylandı" (owner's
 * decision, 28.11.2026); projects that remember their seeded label are upgraded through seededLabels.
 */
const BUILT_IN_OLD_LABELS: Record<string, string[]> = {
  "s:notlu_onay": ["Notlu Onaylandı", "Notlu onaylandı"], // i18n-ok: earlier stored default labels, matched not shown
};

function seededLabelsOf(fields: readonly WorkFieldDef[], statuses: readonly WorkStatusDef[]): Record<string, string> {
  return Object.fromEntries([...fields.map((f) => [`f:${f.key}`, f.label]), ...statuses.map((s) => [`s:${s.key}`, s.label])]);
}

export async function ensureBuiltInTypes(db: Db, projectId: string): Promise<void> {
  const existing = await db
    .select()
    .from(workTypes)
    .where(and(eq(workTypes.projectId, projectId), eq(workTypes.builtIn, true)));
  const have = new Set(existing.map((r) => r.key));
  for (const row of existing) {
    const def = ALL_BUILT_IN_WORK_TYPES.find((t) => t.key === row.key);
    if (!def) continue;
    const seeded = new Set(row.settings.seededKeys ?? [...row.fields.map((f) => `f:${f.key}`), ...row.statuses.map((x) => `s:${x.key}`)]);
    const addFields = def.fields.filter((f) => !seeded.has(`f:${f.key}`) && !row.fields.some((x) => x.key === f.key));
    const defStatuses = def.statuses ?? defaultStatuses(def.category);
    const addStatuses = defStatuses.filter((x) => !seeded.has(`s:${x.key}`) && !row.statuses.some((y) => y.key === x.key));
    const allKeys = [...def.fields.map((f) => `f:${f.key}`), ...defStatuses.map((x) => `s:${x.key}`)];
    const markOnly = !row.settings.seededKeys || allKeys.some((k) => !seeded.has(k));
    const seededName = row.settings.seededName;
    const rename = isSeededDefaultLabel(row.name, def.name, seededName, BUILT_IN_WORK_TYPE_OLD_NAMES[row.key]);
    const remembered = row.settings.seededLabels;
    const defLabels = seededLabelsOf(def.fields, defStatuses);
    let relabelled = 0;
    const relabel = <T extends { key: string; label: string }>(x: T, kind: "f" | "s"): T => {
      const current = defLabels[`${kind}:${x.key}`];
      if (current === undefined || !isSeededDefaultLabel(x.label, current, remembered?.[`${kind}:${x.key}`], BUILT_IN_OLD_LABELS[`${kind}:${x.key}`])) return x;
      relabelled++;
      return { ...x, label: current };
    };
    const fields = row.fields.map((f) => relabel(f, "f"));
    const statuses = row.statuses.map((s) => relabel(s, "s"));
    const labelsKnown = !!remembered && Object.entries(defLabels).every(([k, v]) => remembered[k] === v);
    if (!addFields.length && !addStatuses.length && !markOnly && !rename && seededName === def.name && !relabelled && labelsKnown) continue;
    await db
      .update(workTypes)
      .set({
        fields: [...fields, ...addFields],
        statuses: [...statuses, ...addStatuses],
        ...(rename && { name: def.name }),
        settings: {
          ...row.settings,
          seededKeys: [...new Set([...seeded, ...allKeys])],
          seededName: def.name,
          seededLabels: { ...remembered, ...defLabels },
        },
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(workTypes.id, row.id),
          row.settings.seededKeys
            ? sql`${workTypes.settings}->'seededKeys' = ${JSON.stringify(row.settings.seededKeys)}::jsonb`
            : sql`${workTypes.settings}->'seededKeys' IS NULL`,
        ),
      );
  }
  const missing = ALL_BUILT_IN_WORK_TYPES.filter((t) => !have.has(t.key));
  if (!missing.length) return;
  await db
    .insert(workTypes)
    .values(
      missing.map((t) => {
        const statuses = t.statuses ?? defaultStatuses(t.category);
        return {
          projectId,
          key: t.key,
          name: t.name,
          category: t.category,
          numberingPattern: t.numberingPattern,
          counterGroup: t.counterGroup,
          fields: t.fields,
          statuses,
          settings: {
            ...t.settings,
            seededKeys: [...t.fields.map((f) => `f:${f.key}`), ...statuses.map((x) => `s:${x.key}`)],
            seededName: t.name,
            seededLabels: seededLabelsOf(t.fields, statuses),
          },
          icon: t.icon,
          color: t.color,
          builtIn: true,
        };
      }),
    )
    .onConflictDoNothing();
}

export async function projectTypes(db: Db, projectId: string): Promise<TypeRow[]> {
  await ensureBuiltInTypes(db, projectId);
  return db.select().from(workTypes).where(eq(workTypes.projectId, projectId)).orderBy(asc(workTypes.createdAt));
}

/**
 * A type as its reader sees it: the seeded default texts of a built-in type (name, field labels,
 * status labels) in the reader's language; texts the admin changed as written (localizedWorkType).
 * Only for output: rows written back keep their stored texts.
 */
export function shownType(t: TypeRow, lang: string = currentLanguage()): TypeRow {
  return localizedWorkType(t, lang);
}

export function toTypeDto(row: TypeRow): WorkTypeDto {
  const t = shownType(row);
  return {
    id: t.id,
    projectId: t.projectId,
    key: t.key,
    name: t.name,
    category: t.category,
    numberingPattern: t.numberingPattern,
    counterGroup: t.counterGroup,
    fields: t.fields,
    statuses: t.statuses,
    settings: t.settings,
    defaultWorkflowTemplateId: t.defaultWorkflowTemplateId,
    icon: t.icon,
    color: t.color,
    builtIn: t.builtIn,
    archived: !!t.archivedAt,
  };
}

export function statusDef(t: TypeRow, key: string): WorkStatusDef {
  return shownType(t).statuses.find((s) => s.key === key) ?? { key, label: key, tone: "" };
}

export function initialStatus(t: TypeRow): string {
  const keys = t.statuses.map((s) => s.key);
  if (t.settings.incoming && keys.includes(WORK_STATUS.received)) return WORK_STATUS.received;
  if (keys.includes(WORK_STATUS.draft)) return WORK_STATUS.draft;
  return keys[0] ?? WORK_STATUS.draft;
}

export function viewerOf(a: ProjectAccess): WorkViewer {
  return { userId: a.user.id, companyId: a.principal.companyId ?? null, isProjectAdmin: a.isProjectAdmin };
}

export async function loadVisibleWork(db: Db, a: ProjectAccess, wid: string): Promise<{ work: WorkRow; type: TypeRow }> {
  const [row] = await db
    .select({ work: works, type: workTypes })
    .from(works)
    .innerJoin(workTypes, eq(workTypes.id, works.typeId))
    .where(and(eq(works.id, wid), eq(works.projectId, a.project.id)));
  if (!row) throw notFound(msg("works:entities.work"));
  if (!canSeeWork(row.work, viewerOf(a)) && !(await participantWorkIds(db, a, [row.work.id])).has(row.work.id))
    throw notFound(msg("works:entities.work"));
  return row;
}

export function requireEdit(work: WorkRow, a: ProjectAccess) {
  if (!canEditWork(work, viewerOf(a)))
    throw forbidden(msg("works:errors.editNotAllowed"));
}

export async function allocateNumber(
  tx: Db,
  projectId: string,
  type: TypeRow,
  ctx: {
    projectCode: string;
    fromCompany: string | null;
    fromCode?: string | null;
    toCompany: string | null;
    toCode?: string | null;
    date: Date;
    values?: Record<string, string>;
    subject?: string | null;
  },
): Promise<{ number: string; seq: number }> {
  const nctx = { ...ctx, typeKey: type.key };
  const scope = `${type.counterGroup ? `g:${type.counterGroup}` : `t:${type.key}`}|${numberingScope(type.numberingPattern, nctx)}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    const [row] = await tx
      .insert(workCounters)
      .values({ projectId, scope, value: 1 })
      .onConflictDoUpdate({
        target: [workCounters.projectId, workCounters.scope],
        set: { value: sql`${workCounters.value} + 1` },
      })
      .returning({ value: workCounters.value });
    const seq = row!.value;
    const number = renderWorkNumber(type.numberingPattern, nctx, seq);
    const [taken] = await tx
      .select({ id: works.id })
      .from(works)
      .where(and(eq(works.projectId, projectId), eq(works.typeId, type.id), eq(works.number, number)));
    if (!taken) return { number, seq };
  }
  throw conflict(msg("works:errors.numberFailed"));
}

export async function companyNames(db: Db, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const rows = await companyRows(db, ids);
  return new Map([...rows].map(([id, r]) => [id, r.name]));
}

export async function companyRows(db: Db, ids: (string | null | undefined)[]): Promise<Map<string, { name: string; code: string | null }>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map();
  const rows = await db.select().from(companies).where(inArray(companies.id, unique));
  return new Map(rows.map((r) => [r.id, { name: r.name, code: r.code }]));
}

/**
 * The parties of the project, for {Gönderen} in numbers: the companies of its template slots
 * (idare, müşavir, yüklenici …) when it has any, else the project companies of its members. A
 * member's company outside these (e.g. the operator's own company, brought along as the project
 * creator's company) is not a party, and its code does not belong in the project's numbers.
 */
export async function projectCompanyIds(db: Db, projectId: string): Promise<Set<string>> {
  const slots = await db
    .select({ companyId: projectSlots.companyId })
    .from(projectSlots)
    .where(and(eq(projectSlots.projectId, projectId), isNotNull(projectSlots.companyId)));
  if (slots.length) return new Set(slots.map((r) => r.companyId!));
  const members = await db
    .select({ companyId: projectMembers.companyId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), isNotNull(projectMembers.companyId)));
  return new Set(members.map((r) => r.companyId!));
}

export async function checkCompanies(db: Db, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const found = await companyNames(db, unique);
  if (found.size !== unique.length) throw badRequest(msg("works:errors.companyNotFound"));
}

export async function checkMember(db: Db, projectId: string, userId: string | null | undefined) {
  if (!userId) return;
  const [m] = await db
    .select()
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  if (!m) throw badRequest(msg("works:errors.assigneeNotMember"));
}

export async function companyMembers(db: Db, projectId: string, companyIds: string[]): Promise<string[]> {
  if (!companyIds.length) return [];
  const rows = await db
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), inArray(projectMembers.companyId, companyIds)));
  return rows.map((r) => r.userId);
}

/**
 * A work event's columns. A message the system writes is a Msg (key + parameters): it is kept in
 * `details.msg` and shown in the reader's language (eventMessage); `message` holds it in the
 * installation language for exports and older readers (#289). People's comments stay as typed.
 */
export function eventColumns(message: string | Msg | null, details: Record<string, unknown> | null) {
  if (!isMsg(message)) return { message, details };
  return { message: render(DEFAULT_LANGUAGE, message), details: { ...(details ?? {}), msg: message } };
}

/** An event's message in `lang`: a stored Msg rendered now, older (or typed) text as stored. */
export function eventMessage(e: { kind: string; message: string | null; details: Record<string, unknown> | null }, lang: string): string | null {
  const m = e.details?.msg;
  if (isMsg(m)) return renderStored(lang, m, e.message ?? "");
  // "decided": the outcome label, a default one shown in the reader's language.
  if (e.kind === "decided") return shownOutcomeLabel(e.message, typeof e.details?.outcome === "string" ? e.details.outcome : null, lang);
  return e.message;
}

/** Details as sent to clients: without the stored Msg (eventMessage renders it). */
export function eventDetails(details: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!details || !("msg" in details)) return details;
  const { msg: _msg, ...rest } = details;
  return rest;
}

export async function addEvent(
  db: Db,
  workId: string,
  kind: WorkEventKind,
  userId: string | null,
  message: string | Msg | null = null,
  details: Record<string, unknown> | null = null,
) {
  await db.insert(workEvents).values({ workId, kind, userId, ...eventColumns(message, details) });
}

export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return todayIso(d);
}

export function isClosed(t: TypeRow, status: string): boolean {
  return !!statusDef(t, status).closed;
}

export function toSummary(w: WorkRow, t: TypeRow, names: Map<string, string>, today = todayIso()): WorkSummaryDto {
  const s = statusDef(t, w.status);
  return {
    id: w.id,
    projectId: w.projectId,
    typeId: t.id,
    typeKey: t.key,
    typeName: shownType(t).name,
    category: t.category,
    number: w.number,
    title: w.title,
    status: w.status,
    statusLabel: s.label,
    statusTone: s.tone,
    closed: !!s.closed,
    fromCompanyId: w.fromCompanyId,
    toCompanyIds: w.toCompanyIds,
    ccCompanyIds: w.ccCompanyIds,
    assigneeUserId: w.assigneeUserId,
    dueDate: w.dueDate,
    replyRequired: w.replyRequired,
    // An answered RFI still awaits its closing, but nothing is late any more.
    overdue: !s.closed && w.status !== "cevaplandi" && !!w.dueDate && w.dueDate < today,
    createdBy: w.createdBy,
    createdByName: names.get(w.createdBy),
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
    sentAt: w.sentAt?.toISOString() ?? null,
    parentWorkId: w.parentWorkId,
  };
}
