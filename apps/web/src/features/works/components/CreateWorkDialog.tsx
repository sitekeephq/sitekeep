import { useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import type {
  CompanyDto,
  MemberDto,
  WorkDetailDto,
  WorkFieldDef,
  WorkFieldValues,
  WorkTypeDto,
} from "@sitekeep/shared";
import { fieldValueLabel } from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { numberExample } from "../new-record";
import { worksApi, type LinkInput } from "../../../shared/api/api-works";
import { useLoad, useProject } from "../../../app/context/project";
import { Dialog } from "../../../shared/ui/Dialog";
import { DecimalInput } from "../../../shared/ui/DecimalInput";
import { parseDecimal } from "../../../shared/lib/decimal";
import { FieldLabel, hintId } from "../../../shared/ui/FieldLabel";
import { webCapability } from "../../../sdk/capabilities";
import { FilePickerDialog } from "./WorkDialogs";
import { SecurityClassBadge } from "../../documents/components/SecurityClass";
import type { SecurityClassFields } from "@sitekeep/shared";
import { DateInput } from "../../../shared/ui/DateInput";

/** Prefill from "+ Yeni": what the typed sentence (or a dropped file, "Bırak, kaydet") suggested. */
export interface WorkPrefill {
  title?: string;
  fromCompanyId?: string | null;
  toCompanyIds?: string[];
  /** Field values by key; keys the type does not have are left out. */
  fields?: WorkFieldValues;
  dueDate?: string | null;
  replyRequired?: boolean;
  /** "ilgi" links read from the file. */
  links?: LinkInput[];
  /** Dropped original, attached as "ek" when saved. */
  sourceUploadId?: string | null;
  /** Files of `links` as the form lists them, with their security class (ISO 19650-5, #279). */
  linkedFiles?: (SecurityClassFields & { id: string; name: string })[];
}

/**
 * New work of one of `types`. From "+ Yeni" the type is chosen already (`initialType`) and the
 * title / company come from the typed sentence; "Geri" then returns to the "+ Yeni" dialog.
 */
export function CreateWorkDialog({
  types,
  companies,
  onClose,
  onCreated,
  initialType,
  prefill,
  onBack,
  extra,
}: {
  types: WorkTypeDto[];
  companies: CompanyDto[];
  onClose(): void;
  onCreated(w: WorkDetailDto): void;
  initialType?: WorkTypeDto;
  prefill?: WorkPrefill;
  onBack?(): void;
  /** Shown above the form (e.g. the dropped file and the type select of "Bırak, kaydet"). */
  extra?: ReactNode;
}) {
  // The RFI draft box (AI) is Manage's.
  const RfiDraftBox = webCapability("manage.ui")?.RfiDraftBox;
  const { t } = useTranslation(["works", "common"]);
  const project = useProject();
  const { data: members } = useLoad(() => api.members(project.id), [project.id]);
  const [type, setType] = useState<WorkTypeDto | null>(initialType ?? null);
  const [title, setTitle] = useState(prefill?.title ?? "");
  const [fields, setFields] = useState<WorkFieldValues>(() => (initialType ? prefillFields(initialType, prefill?.fields) : {}));
  const [from, setFrom] = useState<string>(initialType?.settings.incoming ? (prefill?.fromCompanyId ?? "") : "");
  const [to, setTo] = useState<string[]>(prefill?.toCompanyIds ?? []);
  const [cc, setCc] = useState<string[]>([]);
  const [assignee, setAssignee] = useState("");
  const [dueDate, setDueDate] = useState(prefill?.dueDate ?? "");
  const [replyRequired, setReplyRequired] = useState(prefill?.replyRequired ?? false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [coReviewers, setCoReviewers] = useState<string[]>([]);
  const [watchers, setWatchers] = useState<string[]>([]);
  const [attached, setAttached] = useState<{ id: string; name: string }[]>([]);
  const [picking, setPicking] = useState(false);

  const hasPeople = type?.category === "rfi" || type?.category === "submittal";
  const pinned = prefill?.links?.some((l) => l.kind === "markup") ?? false;

  function pick(wt: WorkTypeDto) {
    setType(wt);
    setFields(defaultFields(wt));
  }

  async function submit() {
    if (!type) return;
    setBusy(true);
    setMsg(null);
    try {
      const w = await worksApi.create(project.id, {
        typeId: type.id,
        title,
        fields: cleanFields(fields),
        ...(type.settings.incoming ? { fromCompanyId: from || null } : {}),
        toCompanyIds: to,
        ccCompanyIds: cc,
        assigneeUserId: assignee || null,
        dueDate: dueDate || null,
        replyRequired,
        ...(prefill?.links?.length || attached.length
          ? { links: [...(prefill?.links ?? []), ...attached.map((x) => ({ kind: "file_version" as const, targetId: x.id }))] }
          : {}),
        ...(hasPeople && coReviewers.length ? { coReviewerIds: coReviewers } : {}),
        ...(hasPeople && watchers.length ? { watcherIds: watchers } : {}),
        ...(prefill?.sourceUploadId ? { sourceUploadId: prefill.sourceUploadId } : {}),
      });
      onCreated(w);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={type ? t("createWork.titleOfType", { type: type.name }) : t("createWork.title")} onClose={onClose} wide={!!type}>
      {!type ? (
        <div className="choices">
          {types.map((wt) => (
            <button key={wt.id} className="choice" style={{ textAlign: "left" }} onClick={() => pick(wt)}>
              <strong>{wt.icon} {wt.name}</strong>
              <span className="muted">{numberExample(wt, project.code)}</span>
            </button>
          ))}
        </div>
      ) : (
        <div>
          {extra}
          <FieldLabel htmlFor="work-title" text={t("createWork.fields.title")} hint={t("createWork.hints.title")} />
          <input id="work-title" aria-describedby={hintId("work-title")} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
          {type.settings.incoming && (
            <>
              <FieldLabel htmlFor="work-from" text={t("createWork.fields.fromCompany")} hint={t("createWork.hints.fromCompany")} />
              <select id="work-from" aria-describedby={hintId("work-from")} value={from} onChange={(e) => setFrom(e.target.value)}>
                <option value="">—</option>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </>
          )}
          <FieldLabel
            htmlFor="work-to"
            text={type.settings.incoming ? t("createWork.fields.toIncoming") : t("createWork.fields.to")}
            hint={type.settings.incoming ? t("createWork.hints.toIncoming") : t("createWork.hints.to")}
          />
          <div id="work-to" role="group" aria-describedby={hintId("work-to")}>
            <CompanyChips companies={companies} value={to} onChange={setTo} />
          </div>
          <FieldLabel htmlFor="work-cc" text={t("createWork.fields.cc")} hint={t("createWork.hints.cc")} />
          <div id="work-cc" role="group" aria-describedby={hintId("work-cc")}>
            <CompanyChips companies={companies} value={cc} onChange={setCc} exclude={to} />
          </div>
          <div className="row wrap">
            <div style={{ flex: 1, minWidth: 180 }}>
              <FieldLabel htmlFor="work-owner" text={t("common:fields.owner")} hint={t("createWork.hints.owner")} />
              <MemberSelect id="work-owner" describedBy={hintId("work-owner")} members={members ?? []} value={assignee} onChange={setAssignee} />
            </div>
            <div style={{ flex: 1, minWidth: 160 }}>
              <FieldLabel htmlFor="work-due" text={t("common:fields.dueDate")} hint={t("createWork.hints.dueDate")} />
              <DateInput id="work-due" aria-describedby={hintId("work-due")} value={dueDate} onChange={(v) => setDueDate(v)} />
            </div>
          </div>
          {type.category === "correspondence" && (
            <label className="check" title={t("createWork.hints.replyRequired")}>
              <input type="checkbox" checked={replyRequired} onChange={(e) => setReplyRequired(e.target.checked)} /> {t("createWork.options.replyRequired")}
            </label>
          )}
          {type.category === "rfi" && RfiDraftBox && (
            <RfiDraftBox onDraft={(d) => {
              if (!title.trim()) setTitle(d.title);
              setFields({ ...fields, ...d.fields });
            }} />
          )}
          {/* The official answer is filled by the workflow once the RFI is answered, never at creation. */}
          <FieldInputs defs={type.fields.filter((f) => !(type.category === "rfi" && f.key === "resmi_cevap"))} values={fields} onChange={setFields} />
          {hasPeople && (
            <>
              <FieldLabel htmlFor="work-co-reviewers" text={t("createWork.fields.coReviewers")} hint={t("createWork.hints.coReviewers")} />
              <div id="work-co-reviewers" role="group" aria-describedby={hintId("work-co-reviewers")}>
                <MemberChips members={members ?? []} value={coReviewers} onChange={setCoReviewers} exclude={watchers} />
              </div>
              <p className="muted small">{t("createWork.coReviewersHint")}</p>
              <FieldLabel htmlFor="work-watchers" text={t("createWork.fields.watchers")} hint={t("createWork.hints.watchers")} />
              <div id="work-watchers" role="group" aria-describedby={hintId("work-watchers")}>
                <MemberChips members={members ?? []} value={watchers} onChange={setWatchers} exclude={coReviewers} />
              </div>
            </>
          )}
          {type.category !== "generic" && !prefill?.sourceUploadId && (
            <>
              <FieldLabel htmlFor="work-attachments" text={t("common:fields.attachments")} hint={t("createWork.hints.attachments")} />
              {pinned && <p className="small" data-testid="sheet-pin-note">{t("createWork.sheetPinned")}</p>}
              <ul className="plain">
                {prefill?.linkedFiles?.map((x) => (
                  <li key={x.id} className="row" data-testid="transmittal-file">
                    <span>{x.name}</span> <SecurityClassBadge item={x} />
                  </li>
                ))}
                {attached.map((x) => (
                  <li key={x.id} className="row">
                    <span>{x.name}</span>
                    <button type="button" className="small" onClick={() => setAttached(attached.filter((y) => y.id !== x.id))}>{t("common:actions.remove")}</button>
                  </li>
                ))}
              </ul>
              <button type="button" className="small" aria-describedby={hintId("work-attachments")} onClick={() => setPicking(true)}>{t("createWork.addAttachment")}</button>
            </>
          )}
          {picking && (
            <FilePickerDialog
              exclude={attached.map((x) => x.id)}
              onClose={() => setPicking(false)}
              onPick={(ids, names) => {
                setAttached([...attached, ...ids.map((id, i) => ({ id, name: names[i] ?? id }))]);
                setPicking(false);
              }}
            />
          )}
          <p className="muted small">
            <Trans t={t} i18nKey="createWork.numberHint" values={{ pattern: type.numberingPattern }} components={{ mono: <span className="mono" /> }} />
          </p>
          {msg && <p className="error">{msg}</p>}
          <div className="dialog-actions">
            <button onClick={() => (onBack && initialType ? onBack() : setType(null))}>{t("common:actions.back")}</button>
            <button className="primary" disabled={!title.trim() || busy} onClick={() => void submit()}>{t("common:actions.save")}</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Defaults plus prefilled values of fields the type has. */
function prefillFields(t: WorkTypeDto, values: WorkFieldValues | undefined): WorkFieldValues {
  const out = defaultFields(t);
  for (const [k, v] of Object.entries(values ?? {})) {
    if (t.fields.some((f) => f.key === k) && v !== null && v !== "") out[k] = v;
  }
  return out;
}

/** Required list fields start with their first option. */
function defaultFields(t: WorkTypeDto): WorkFieldValues {
  const init: WorkFieldValues = {};
  for (const f of t.fields) if (f.type === "list" && f.required && f.options?.length) init[f.key] = f.options[0]!;
  return init;
}

function cleanFields(v: WorkFieldValues): WorkFieldValues {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== "" && x !== null && x !== undefined));
}

export function FieldInputs({
  defs,
  values,
  onChange,
  disabled,
}: {
  defs: WorkFieldDef[];
  values: WorkFieldValues;
  onChange(v: WorkFieldValues): void;
  disabled?: boolean;
}) {
  const set = (k: string, v: string | number | boolean | null) => onChange({ ...values, [k]: v });
  return (
    <>
      {defs.map((d) => {
        const v = values[d.key];
        const id = `work-field-${d.key}`;
        const label = `${d.label}${d.required ? " *" : ""}`;
        if (d.type === "boolean") {
          return (
            <label key={d.key} className="check">
              <input type="checkbox" disabled={disabled} checked={v === true} onChange={(e) => set(d.key, e.target.checked)} /> {label}
            </label>
          );
        }
        return (
          <div key={d.key}>
            {/* The type's own explanation of the field ("help") is its hint (#307). */}
            {d.help ? <FieldLabel htmlFor={id} text={label} hint={d.help} /> : <label htmlFor={id}>{label}</label>}
            {d.type === "textarea" ? (
              <textarea id={id} aria-describedby={d.help ? hintId(id) : undefined} disabled={disabled} value={String(v ?? "")} onChange={(e) => set(d.key, e.target.value)} />
            ) : d.type === "list" ? (
              <select id={id} aria-describedby={d.help ? hintId(id) : undefined} disabled={disabled} value={String(v ?? "")} onChange={(e) => set(d.key, e.target.value || null)}>
                <option value="">—</option>
                {d.options?.map((o) => <option key={o} value={o}>{fieldValueLabel(d, o)}</option>)}
              </select>
            ) : d.type === "number" ? (
              <DecimalInput
                id={id}
                aria-describedby={d.help ? hintId(id) : undefined}
                disabled={disabled}
                placeholder={d.help}
                value={typeof v === "number" ? v : typeof v === "string" && v ? parseDecimal(v) : null}
                onChange={(n) => set(d.key, n)}
              />
            ) : (
              <input
                id={id}
                aria-describedby={d.help ? hintId(id) : undefined}
                disabled={disabled}
                type={d.type === "date" ? "date" : "text"}
                placeholder={d.help}
                value={String(v ?? "")}
                onChange={(e) => set(d.key, e.target.value)}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

export function CompanyChips({
  companies,
  value,
  onChange,
  exclude = [],
  disabled,
}: {
  companies: CompanyDto[];
  value: string[];
  onChange(v: string[]): void;
  exclude?: string[];
  disabled?: boolean;
}) {
  const { t } = useTranslation(["works", "common"]);
  return (
    <div className="row wrap">
      {companies.filter((c) => !exclude.includes(c.id)).map((c) => {
        const on = value.includes(c.id);
        return (
          <button
            key={c.id}
            type="button"
            disabled={disabled}
            className={on ? "primary small" : "small"}
            onClick={() => onChange(on ? value.filter((x) => x !== c.id) : [...value, c.id])}
          >
            {c.name}
          </button>
        );
      })}
      {!companies.length && <span className="muted small">{t("createWork.noCompanies")}</span>}
    </div>
  );
}

/** Several project members as toggle buttons (co-reviewers, watchers). */
export function MemberChips({
  members,
  value,
  onChange,
  exclude = [],
  disabled,
}: {
  members: MemberDto[];
  value: string[];
  onChange(v: string[]): void;
  exclude?: string[];
  disabled?: boolean;
}) {
  return (
    <div className="row wrap">
      {members.filter((m) => !exclude.includes(m.userId)).map((m) => {
        const on = value.includes(m.userId);
        return (
          <button
            key={m.userId}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            className={on ? "primary small" : "small"}
            onClick={() => onChange(on ? value.filter((x) => x !== m.userId) : [...value, m.userId])}
          >
            {m.name}{m.companyName ? ` (${m.companyName})` : ""}
          </button>
        );
      })}
    </div>
  );
}

export function MemberSelect({
  members,
  value,
  onChange,
  disabled,
  id,
  describedBy,
}: {
  members: MemberDto[];
  value: string;
  onChange(v: string): void;
  disabled?: boolean;
  id?: string;
  /** Id of the field's hint (aria-describedby). */
  describedBy?: string;
}) {
  return (
    <select id={id} aria-describedby={describedBy} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">—</option>
      {members.map((m) => <option key={m.userId} value={m.userId}>{m.name}{m.companyName ? ` (${m.companyName})` : ""}</option>)}
    </select>
  );
}
