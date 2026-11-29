import { Fragment, useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  allowedSuitability,
  defaultSuitability,
  initialRevision,
  nextRevision,
  validateAttributes,
  validateCodes,
  validateName,
  type EffectiveAttributeDto,
  type FolderDto,
  type SuggestFileResultDto,
} from "@sitekeep/shared";
import { formatSize } from "../../../shared/api/api";
import { documentsApi, type DocIntelSuggestResult, type UploadPreviewRow, type UploadResult } from "../api";
import { dirOf } from "../upload-tree";
import { DocumentCodeConflictNote } from "./DocumentCodeConflictNote";
import { AttributeInput } from "../../../shared/ui/AttributeInput";
import { ConfidenceBadge } from "./AntetPanel";
import { Icon } from "../../../shared/ui/Icon";
import { Dialog } from "../../../shared/ui/Dialog";
import { FieldLabel, hintId } from "../../../shared/ui/FieldLabel";
import { LoadingSpinner } from "../../../shared/ui/LoadingIndicator";
import { codeErrorText, codeHints, useFolderCodes } from "./cde/CodeChips";

/** PDFs up to this size are sent for a title-block suggestion (server limit, nothing is stored). */
const SUGGEST_MAX_BYTES = 30 * 1024 * 1024;
/** Files per suggestion request (server SUGGEST_MAX_FILES). */
const SUGGEST_BATCH = 20;
/** A folder upload reads at most this many PDFs' title blocks by itself (the rest keep their names). */
const SUGGEST_FOLDER_MAX = 200;

interface Plan {
  accept: boolean;
  name: string;
  attrs: Record<string, string>;
  open: boolean;
}

const isPdf = (f: File) => /\.pdf$/i.test(f.name);

/**
 * Checks names against the folder's naming standard first, then uploads the valid files.
 * Same flow the AECPilot delivery uses: validate → upload → report.
 * PDFs get an "Antetten öneri": a name and attributes read from the title block, which the user
 * accepts per file or for all files at once.
 */
export function UploadDialog({
  projectId,
  folder,
  attributes = [],
  files,
  existing = [],
  onClose,
  onDone,
}: {
  projectId: string;
  folder: FolderDto;
  /** Attribute definitions that apply to the folder. */
  attributes?: EffectiveAttributeDto[];
  files: File[];
  /** Files already in the folder: an upload with the same name becomes their next version. */
  existing?: { name: string; currentVersion: number; latest?: { revisionCode?: string | null } }[];
  onClose(): void;
  onDone(): void;
}) {
  const { t, i18n } = useTranslation(["documents", "common"]);
  const { t: tc } = useTranslation("cde");
  // The pre-upload preview from the server (naming check, new version, required attributes), per file.
  const [preview, setPreview] = useState<Record<string, UploadPreviewRow> | null>(null);
  // Fix in place: a file's new name and its own attribute values, typed in the table before anything is stored.
  const [renames, setRenames] = useState<Record<string, string>>({});
  const [fileAttrs, setFileAttrs] = useState<Record<string, Record<string, string>>>({});
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  // A dropped or picked folder: the files carry the sub-folder they came from.
  const folderMode = files.some((f) => dirOf(f).length > 0);
  const keyOf = (f: File) => [...dirOf(f), f.name].join("/");
  const [standard, setStandard] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UploadResult | null>(null);
  // Per-file failures when nothing was stored (the form stays open), e.g. a code conflict.
  const [failed, setFailed] = useState<Record<string, UploadResult["results"][number]>>({});
  const renameSig = JSON.stringify(renames);
  const [error, setError] = useState<string | null>(null);
  // Title-block suggestions per file key (sub-folder path + name: a folder upload may repeat a name).
  const [intel, setIntel] = useState<{ standard: DocIntelSuggestResult["standard"]; aiAvailable: boolean; byKey: Record<string, SuggestFileResultDto> } | null>(null);
  const [intelBusy, setIntelBusy] = useState<"read" | "ai" | null>(null);
  const [intelError, setIntelError] = useState<string | null>(null);
  const [plans, setPlans] = useState<Record<string, Plan>>({});
  // ISO 19650 codes of the new versions (docs/features/CDE_STATES.md "Codes").
  const codeRules = useFolderCodes(projectId, folder.id);
  const [suitability, setSuitability] = useState("");
  const [revision, setRevision] = useState("");
  const [codesPrefilled, setCodesPrefilled] = useState(false);

  useEffect(() => {
    let alive = true;
    // A rename in the table is checked again a moment after the last key.
    const timer = setTimeout(
      () => {
        documentsApi
          .uploadPreview(projectId, folder.id, files.map((f) => ({ dir: dirOf(f), name: renames[keyOf(f)] ?? f.name })))
          .then((r) => {
            if (!alive) return;
            setStandard(r.standards[0] ?? null);
            setPreview(Object.fromEntries(r.results.map((x, i) => [keyOf(files[i]!), x])));
          })
          .catch((e: Error) => alive && setError(e.message));
      },
      renameSig === "{}" ? 0 : 300,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, folder.id, files, renameSig]);

  // Title-block suggestions (PDF): also for a folder upload, read per sub-folder (names are unique
  // there) against the upload folder's naming standard, at most SUGGEST_FOLDER_MAX files.
  const allPdfs = files.filter((f) => isPdf(f) && f.size <= SUGGEST_MAX_BYTES);
  const pdfs = folderMode ? allPdfs.slice(0, SUGGEST_FOLDER_MAX) : allPdfs;

  function applyIntel(r: DocIntelSuggestResult, byKey: Record<string, SuggestFileResultDto>, keepAccepted: boolean) {
    setIntel((cur) => ({ standard: r.standard, aiAvailable: r.aiAvailable, byKey: { ...(cur?.byKey ?? {}), ...byKey } }));
    setPlans((cur) => {
      const next = { ...cur };
      for (const [key, x] of Object.entries(byKey)) {
        const s = x.suggestion;
        const prev = cur[key];
        next[key] = {
          accept: keepAccepted && prev ? prev.accept : false,
          name: s?.name ?? prev?.name ?? x.name,
          attrs: Object.fromEntries((s?.attributes ?? []).map((a) => [a.name, a.value])),
          open: prev?.open ?? false,
        };
      }
      return next;
    });
  }

  async function readTitleBlocks(ai: boolean, only?: File[]) {
    const list = only ?? pdfs;
    if (!list.length) return;
    setIntelBusy(ai ? "ai" : "read");
    setIntelError(null);
    try {
      // One request per sub-folder and per SUGGEST_BATCH files; results are matched back by name.
      const groups = new Map<string, File[]>();
      for (const f of list) groups.set(dirOf(f).join("/"), [...(groups.get(dirOf(f).join("/")) ?? []), f]);
      let last: DocIntelSuggestResult | null = null;
      const byKey: Record<string, SuggestFileResultDto> = {};
      for (const group of groups.values())
        for (let i = 0; i < group.length; i += SUGGEST_BATCH) {
          const batch = group.slice(i, i + SUGGEST_BATCH);
          last = await documentsApi.docIntelSuggest(projectId, folder.id, batch, ai);
          for (const f of batch) {
            const x = last.results.find((r) => r.name === f.name);
            if (x) byKey[keyOf(f)] = x;
          }
        }
      if (last) applyIntel(last, byKey, ai);
    } catch (e) {
      setIntelError((e as Error).message);
    } finally {
      setIntelBusy(null);
    }
  }

  useEffect(() => {
    void readTitleBlocks(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, folder.id, files]);

  const intelOf = (f: File): SuggestFileResultDto | undefined => intel?.byKey[keyOf(f)];
  const nameProblems = (name: string): string[] => (intel?.standard ? validateName(intel.standard, name, i18n.language).errors : []);
  const planOf = (f: File) => (plans[keyOf(f)]?.accept ? plans[keyOf(f)] : undefined);
  const effectiveName = (f: File) => planOf(f)?.name ?? renames[keyOf(f)] ?? f.name;
  const prior = (name: string) => existing.find((e) => e.name.normalize("NFC") === name.normalize("NFC"));
  const fileErrors = (f: File): string[] | undefined => {
    const p = planOf(f);
    if (p) return nameProblems(p.name);
    const row = preview?.[keyOf(f)];
    if (!row) return undefined;
    return row.invalidName ? [t("upload.errors.invalidName")] : row.nameErrors;
  };
  /** Required attributes of this file that nothing fills yet (the common form, an accepted suggestion or its own cell). */
  const missingOf = (f: File): string[] => {
    const row = preview?.[keyOf(f)];
    if (!row) return [];
    const plan = planOf(f);
    return row.missingRequired.filter((n) => !filled[n] && !fileAttrs[keyOf(f)]?.[n]?.trim() && !plan?.attrs[n]?.trim());
  };

  const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()));
  const valid = files.filter((f) => preview && !fileErrors(f)?.length && !missingOf(f).length);
  // Required values may already be on the file when a new version is uploaded; the server
  // has the final word, so only invalid values block the button here.
  const attrErrors = validateAttributes(attributes, filled, { partial: true, lang: i18n.language });
  const planAttrErrors = files.flatMap((f) => {
    const p = planOf(f);
    if (!p) return [];
    const own = Object.fromEntries(Object.entries(p.attrs).filter(([, v]) => v.trim()));
    return validateAttributes(attributes, own, { partial: true, lang: i18n.language }).map((e) => `${f.name}: ${e.message}`);
  });
  const missingRequired = attributes.filter((d) => d.required && !filled[d.name]);
  const codeState = codeRules?.state ?? null;
  const priorOf = (f: File) => {
    const next = preview?.[keyOf(f)]?.nextVersion;
    return next ? { name: effectiveName(f), currentVersion: next - 1, latest: prior(effectiveName(f))?.latest } : prior(effectiveName(f));
  };
  const newVersions = files.filter((f) => priorOf(f));
  // WIP: S0 and the proposed revision (P01.01 for new documents, the next one for a single new version).
  useEffect(() => {
    if (!codeRules || codesPrefilled || codeState !== "wip") return;
    setCodesPrefilled(true);
    setSuitability(defaultSuitability(codeRules.profile, codeState) ?? "");
    if (!newVersions.length) setRevision(initialRevision(codeRules.profile, codeState) ?? "");
    else if (files.length === 1)
      setRevision(nextRevision(codeRules.profile, newVersions[0] ? priorOf(newVersions[0])?.latest?.revisionCode : null, codeState, codeState) ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeRules, codeState]);
  const codeCheck = codeRules ? validateCodes(codeRules.profile, codeState, { suitabilityCode: suitability, revisionCode: revision }) : null;
  // Codes that do not fit block the upload only when the project enforces the ISO 19650 rules (D-8);
  // otherwise they are stored and shown as a warning.
  const codeProblems = codeCheck?.errors ?? [];
  const codeEnforced = !!codeRules?.dto.enforceTransitions;
  const codeErrors = codeEnforced ? codeProblems : [];
  const suggestable = files.filter((f) => {
    const s = intelOf(f)?.suggestion;
    return !!s?.name && !s.unchanged;
  });
  const openFields = files.filter((f) => {
    const r = intelOf(f);
    return !!r?.suggestion && !r.suggestion.ok && !!r.antet;
  });

  function setPlan(key: string, patch: Partial<Plan>) {
    setPlans((cur) => ({ ...cur, [key]: { ...cur[key]!, ...patch } }));
  }

  async function upload() {
    setTouched(true);
    if (attrErrors.length || planAttrErrors.length || codeErrors.length) return;
    setBusy(true);
    setError(null);
    setFailed({});
    try {
      type Res = UploadResult["results"][number] & { key?: string };
      const all: Res[] = [];
      let std: string | null = null;
      // Sub-folders of a dropped folder are created first (one request); files then go to their own folder.
      const targets = new Map<string, string>();
      if (folderMode) {
        const wanted = [...new Map(valid.map((f) => [dirOf(f).join("/"), dirOf(f)])).values()].filter((d) => d.length);
        if (wanted.length) {
          const made = await documentsApi.ensurePath(projectId, folder.id, wanted);
          wanted.forEach((d, i) => targets.set(d.join("/"), made.folders[i]!.id));
        }
      }
      const folderOf = (f: File) => targets.get(dirOf(f).join("/")) ?? folder.id;
      const send = async (target: string, list: File[], attrs: Record<string, string>) => {
        const r = await documentsApi.upload(projectId, target, list, comment || undefined, attrs, codeCheck?.codes);
        std = r.standard;
        return r.results ?? [];
      };
      const own = (f: File) => Object.fromEntries(Object.entries(fileAttrs[keyOf(f)] ?? {}).filter(([, v]) => v.trim()));
      const edited = (f: File) => !!planOf(f) || !!renames[keyOf(f)] || Object.keys(own(f)).length > 0;
      // Files without changes of their own go in one request per folder.
      const groups = new Map<string, File[]>();
      for (const f of valid.filter((x) => !edited(x))) {
        const k = folderOf(f);
        groups.set(k, [...(groups.get(k) ?? []), f]);
      }
      for (const [target, list] of groups) {
        const results = await send(target, list, filled);
        for (const x of results) all.push({ ...x, key: list.find((f) => f.name === x.name) ? keyOf(list.find((f) => f.name === x.name)!) : undefined });
      }
      // Files with an accepted suggestion or a fix of their own are sent one by one: own name and own attributes.
      for (const f of valid.filter(edited)) {
        const p = planOf(f);
        const name = effectiveName(f);
        const planAttrs = p ? Object.fromEntries(Object.entries(p.attrs).filter(([, v]) => v.trim())) : {};
        const renamed = name === f.name ? f : new File([f], name, { type: f.type, lastModified: f.lastModified });
        // Values typed in the common form win over a suggestion; a value typed in the file's own row wins over both.
        const results = await send(folderOf(f), [renamed], { ...planAttrs, ...filled, ...own(f) });
        for (const x of results) all.push({ ...x, key: keyOf(f) });
      }
      if (all.some((x) => x.ok)) {
        setResult({ standard: std, results: all });
        onDone();
      } else {
        // Nothing was stored: keep the form so the values can be fixed and sent again.
        setFailed(Object.fromEntries(all.map((x) => [x.key ?? x.name, x])));
        setError(all.map((x) => `${x.name}: ${x.errors.join("; ")}`).join(" · ") || t("upload.errors.failed"));
      }
      if (all.length && all.some((x) => !x.ok) && all.some((x) => x.ok)) {
        setFailed(Object.fromEntries(all.filter((x) => !x.ok).map((x) => [x.key ?? x.name, x])));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={t("upload.title", { folder: folder.name })} onClose={onClose} wide>
      {standard ? (
        <p className="notice small">
          <Trans t={t} i18nKey="upload.standardRequired" values={{ standard }} components={{ b: <strong /> }} />
        </p>
      ) : (
        <p className="muted small">{t("upload.noStandard")}</p>
      )}
      {pdfs.length > 0 && !result && (
        <div className="row wrap small" style={{ marginBottom: 8 }}>
          {intelBusy === "read" ? (
            <span className="muted">{t("upload.readingTitleBlocks")}</span>
          ) : intel ? (
            <span className="muted">{t("upload.suggestionsFound", { count: suggestable.length })}</span>
          ) : null}
          {intelError && <span className="error">{t("upload.errors.titleBlock", { error: intelError })}</span>}
          {allPdfs.length > pdfs.length && <span className="muted">{t("upload.suggestionsLimited", { count: pdfs.length, total: allPdfs.length })}</span>}
          <div className="spacer" />
          {intel?.aiAvailable && openFields.length > 0 && (
            <button
              className="small"
              disabled={!!intelBusy}
              title={t("upload.aiHint")}
              onClick={() => void readTitleBlocks(true, openFields)}
            >
              {intelBusy === "ai" ? t("upload.status.aiThinking") : t("upload.actions.refineWithAi", { count: openFields.length })}
            </button>
          )}
          {suggestable.length > 0 && (
            <button
              className="small primary"
              disabled={!!intelBusy}
              onClick={() => {
                for (const f of suggestable) setPlan(keyOf(f), { accept: true });
              }}
            >
              {t("upload.actions.applyAll")}
            </button>
          )}
        </div>
      )}
      <table className="phone-cards upload-table" data-testid="upload-preview">
        <thead>
          <tr>
            <th>{t("common:fields.file")}</th>
            {folderMode && <th>{t("common:fields.folder")}</th>}
            <th style={{ width: 90 }}>{t("common:fields.size")}</th>
            <th>{t("upload.columns.check")}</th>
            <th>{t("upload.columns.version")}</th>
            <th>{t("upload.columns.required")}</th>
          </tr>
        </thead>
        <tbody>
          {files.map((f) => {
            const key = keyOf(f);
            const errs = fileErrors(f);
            const shown = effectiveName(f);
            const res = result?.results.find((r) => (r as { key?: string }).key === key) ?? failed[key];
            const info = intelOf(f);
            const plan = plans[key];
            const row = preview?.[key];
            const missing = missingOf(f);
            const fixing = !result && (editing[key] || !!errs?.length);
            return (
              <Fragment key={key}>
                <tr data-testid="upload-row">
                  <td className="mono pc-title">
                    {plan?.accept ? (
                      <>
                        <div className="muted" style={{ textDecoration: "line-through" }}>
                          {f.name}
                        </div>
                        <div>{shown}</div>
                      </>
                    ) : (
                      <>
                        {renames[key] && renames[key] !== f.name && <div className="muted" style={{ textDecoration: "line-through" }}>{f.name}</div>}
                        <span>{shown}</span>
                      </>
                    )}
                    {!result && !plan?.accept && (
                      <button
                        type="button"
                        className="ghost small upload-fix"
                        title={t("upload.fix.rename")}
                        aria-label={t("upload.fix.renameFor", { name: f.name })}
                        onClick={() => setEditing((e) => ({ ...e, [key]: !e[key] }))}
                      >
                        <Icon name="pen" size={14} />
                      </button>
                    )}
                    {fixing && !plan?.accept && (
                      <input
                        className="mono upload-fix-input"
                        value={renames[key] ?? f.name}
                        aria-label={t("upload.fix.nameOf", { name: f.name })}
                        data-testid="upload-rename"
                        onChange={(e) => setRenames((r) => ({ ...r, [key]: e.target.value }))}
                      />
                    )}
                  </td>
                  {folderMode && (
                    <td className="small" data-label={t("common:fields.folder")}>
                      <span className="mono">{dirOf(f).join(" / ") || "—"}</span>
                      {row?.newFolder && <span className="badge info" style={{ marginLeft: 4 }}>{t("upload.newFolder")}</span>}
                    </td>
                  )}
                  <td className="muted" data-label={t("common:fields.size")}>{formatSize(f.size)}</td>
                  <td data-label={t("upload.columns.check")}>
                    {res ? (
                      res.ok ? (
                        <>
                          <span className="badge ok">{t("upload.uploadedVersion", { version: res.version })}</span>
                          {res.warning && <DocumentCodeConflictNote conflict={res.warning} warning />}
                          {res.warnings?.map((w) => (
                            <div key={w.field} className="small" data-testid="upload-code-warning">
                              <span className="badge warn">{tc("codes.warning")}</span> {w.message}
                            </div>
                          ))}
                        </>
                      ) : res.conflict ? (
                        <DocumentCodeConflictNote conflict={res.conflict} />
                      ) : (
                        <span className="badge danger">{res.errors.join("; ")}</span>
                      )
                    ) : !preview ? (
                      <span className="muted small">{t("upload.checking")}</span>
                    ) : errs?.length ? (
                      <span className="small" style={{ color: "var(--danger)" }} data-testid="upload-name-errors">{errs.join(" · ")}</span>
                    ) : (
                      <span className="badge ok">{t("upload.nameOk")}</span>
                    )}
                  </td>
                  <td data-label={t("upload.columns.version")}>
                    {!res && preview && !errs?.length && (
                      priorOf(f) ? (
                        <span className="badge info" title={t("upload.newVersionHint")} data-testid="upload-version">
                          {t("upload.newVersion", { version: priorOf(f)!.currentVersion + 1 })}
                        </span>
                      ) : (
                        <span className="badge ok" data-testid="upload-version">{t("upload.newFile")}</span>
                      )
                    )}
                  </td>
                  <td data-label={t("upload.columns.required")}>
                    {!res && row && row.requiredAttributes.length === 0 && <span className="muted small">—</span>}
                    {!res && row && row.requiredAttributes.length > 0 && missing.length === 0 && <span className="badge ok">{t("upload.requiredOk")}</span>}
                    {!res && missing.map((name) => {
                      const def = attributes.find((d) => d.name === name);
                      const set = (v: string) => setFileAttrs((a) => ({ ...a, [key]: { ...a[key], [name]: v } }));
                      return (
                        <div key={name} className="upload-required" data-testid="upload-required">
                          <label>{name} <span style={{ color: "var(--danger)" }}>*</span></label>
                          {def ? <AttributeInput def={def} value={fileAttrs[key]?.[name] ?? ""} onChange={set} emptyLabel={t("upload.attributes.choose")} /> : <input value={fileAttrs[key]?.[name] ?? ""} onChange={(e) => set(e.target.value)} />}
                        </div>
                      );
                    })}
                  </td>
                </tr>
                {!result && info && plan && (
                  <tr className="pc-detail">
                    <td colSpan={folderMode ? 6 : 5} style={{ paddingTop: 0 }}>
                      <SuggestionRow
                        info={info}
                        plan={plan}
                        attributes={attributes}
                        problems={plan.accept ? nameProblems(plan.name) : []}
                        onChange={(p) => setPlan(key, p)}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {!result && attributes.length > 0 && (
        <div className="card" style={{ padding: 12, marginTop: 12 }}>
          <h3>{t("upload.attributes.heading")}</h3>
          <p className="muted small" style={{ marginTop: 0 }}>
            {t("upload.attributes.help")}
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "0 12px" }}>
            {attributes.map((d) => (
              <div key={d.id}>
                <label>
                  {d.name}
                  {d.required && <span style={{ color: "var(--danger)" }}> *</span>}
                </label>
                <AttributeInput
                  def={d}
                  value={values[d.name] ?? ""}
                  onChange={(v) => setValues((s) => ({ ...s, [d.name]: v }))}
                  emptyLabel={t("upload.attributes.choose")}
                />
              </div>
            ))}
          </div>
          {(touched || Object.keys(filled).length > 0) && attrErrors.length > 0 && (
            <p className="error small">{attrErrors.map((e) => e.message).join(" ")}</p>
          )}
          {missingRequired.length > 0 && (
            <p className="muted small">
              {t("upload.attributes.missingRequired", { names: missingRequired.map((d) => d.name).join(", ") })}
            </p>
          )}
        </div>
      )}
      {planAttrErrors.length > 0 && <p className="error small">{planAttrErrors.join(" ")}</p>}
      {!result && codeRules && codeState && (
        <div className="card" style={{ padding: 12, marginTop: 12 }} data-testid="upload-codes">
          <h3>{tc("codes.upload.heading")}</h3>
          <p className="muted small" style={{ marginTop: 0 }}>
            {tc("codes.upload.help", { state: tc(`states.${codeState}`), ...codeHints(codeRules.profile, codeState) })}
            {codeRules.dto.enforceTransitions && ` ${tc("codes.upload.autoFill")}`}
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "0 12px" }}>
            <div>
              <FieldLabel htmlFor="upload-suitability" text={tc("codes.suitability")} hint={t("upload.hints.suitability")} />
              <input id="upload-suitability" aria-describedby={hintId("upload-suitability")} list="upload-suitability-list" value={suitability} onChange={(e) => setSuitability(e.target.value)} />
              <datalist id="upload-suitability-list">
                {allowedSuitability(codeRules.profile, codeState).map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
            <div>
              <FieldLabel htmlFor="upload-revision" text={tc("codes.revision")} hint={t("upload.hints.revision")} />
              <input id="upload-revision" aria-describedby={hintId("upload-revision")} value={revision} onChange={(e) => setRevision(e.target.value)} />
            </div>
          </div>
          {newVersions.length > 1 && revision.trim() && <p className="muted small">{tc("codes.upload.multipleVersions")}</p>}
          {codeProblems.length > 0 && (
            <p className={codeEnforced ? "error small" : "small"} data-testid={codeEnforced ? "upload-codes-error" : "upload-codes-warning"}>
              {!codeEnforced && <span className="badge warn">{tc("codes.warning")}</span>} {codeProblems.map((e) => codeErrorText(tc, e, codeState)).join(" ")}
            </p>
          )}
        </div>
      )}
      {!result && (
        <>
          <FieldLabel htmlFor="upload-comment" text={t("upload.fields.comment")} hint={t("upload.hints.comment")} />
          <input id="upload-comment" aria-describedby={hintId("upload-comment")} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("upload.commentPlaceholder")} />
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        {result ? (
          <button className="primary" onClick={onClose}>
            {t("common:actions.close")}
          </button>
        ) : (
          <>
            <button onClick={onClose}>{t("common:actions.cancel")}</button>
            <button
              className="primary"
              disabled={busy || !valid.length || attrErrors.length > 0 || planAttrErrors.length > 0 || codeErrors.length > 0}
              onClick={() => void upload()}
            >
              {busy ? <LoadingSpinner className="small" /> : t("upload.actions.upload", { count: valid.length })}
            </button>
          </>
        )}
      </div>
    </Dialog>
  );
}

function SuggestionRow({
  info,
  plan,
  attributes,
  problems,
  onChange,
}: {
  info: SuggestFileResultDto;
  plan: Plan;
  attributes: EffectiveAttributeDto[];
  problems: string[];
  onChange(p: Partial<Plan>): void;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const s = info.suggestion;
  if (info.error) return <div className="muted small">{t("upload.suggestion.error", { error: info.error })}</div>;
  if (!s || !info.antet) return null;
  const rev = info.revision?.value;
  return (
    <div className="card small" style={{ padding: "6px 10px" }}>
      <div className="row wrap">
        <strong>{t("upload.suggestion.label")}</strong>
        {s.name ? (
          s.unchanged ? (
            <span className="muted">{t("upload.suggestion.alreadyValid")}</span>
          ) : (
            <span className="mono">{s.name}</span>
          )
        ) : (
          <span className="muted">{s.errors.length ? t("upload.suggestion.noNameWithErrors", { errors: s.errors.join("; ") }) : t("upload.suggestion.noName")}</span>
        )}
        {rev && <span className="badge info">{t("upload.suggestion.rev", { rev })}</span>}
        {s.ai?.used && (
          <span className={`badge ${s.ai.accepted ? "ok" : "warn"}`} title={s.ai.note}>
            {s.ai.accepted ? t("upload.suggestion.withAi") : t("upload.suggestion.aiRejected")}
          </span>
        )}
        <div className="spacer" />
        {s.name && !s.unchanged && (
          <button className={plan.accept ? "small" : "small primary"} onClick={() => onChange({ accept: !plan.accept })}>
            {plan.accept ? t("upload.suggestion.actions.undo") : t("common:actions.apply")}
          </button>
        )}
        <button className="small ghost" onClick={() => onChange({ open: !plan.open })}>
          {plan.open ? t("common:actions.hide") : t("upload.suggestion.actions.details")}
        </button>
      </div>
      {plan.open && (
        <div className="stack" style={{ marginTop: 6 }}>
          {plan.accept && (
            <div>
              <label>{t("upload.suggestion.fields.name")}</label>
              <input className="mono" value={plan.name} onChange={(e) => onChange({ name: e.target.value })} />
              {problems.length > 0 && <p className="error small">{problems.join(" · ")}</p>}
            </div>
          )}
          {s.fields.length > 0 && (
            <table className="props-table">
              <tbody>
                {s.fields.map((f) => (
                  <tr key={f.field}>
                    <td>{f.field}</td>
                    <td className="mono" style={{ whiteSpace: "nowrap" }}>
                      {f.value ?? <span className="muted">—</span>}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <ConfidenceBadge value={f.confidence} ambiguous={f.ambiguous} />
                    </td>
                    <td className="muted">
                      {f.explanation}
                      {f.alternatives.length > 0 && t("upload.suggestion.alternatives", { values: f.alternatives.join(", ") })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {s.attributes.length > 0 && (
            <div>
              <div className="muted">{t("upload.suggestion.attributes")}</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "0 12px" }}>
                {s.attributes.map((a) => {
                  const def = attributes.find((d) => d.name === a.name);
                  const set = (v: string) => onChange({ attrs: { ...plan.attrs, [a.name]: v } });
                  return (
                    <div key={a.name} title={a.explanation}>
                      <label>
                        {a.name}
                        {a.freeForm && <span className="muted"> {t("upload.suggestion.freeForm")}</span>}
                      </label>
                      {def ? (
                        <AttributeInput def={def} value={plan.attrs[a.name] ?? ""} onChange={set} />
                      ) : (
                        <input value={plan.attrs[a.name] ?? ""} onChange={(e) => set(e.target.value)} />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {info.antet.note && <div className="muted">{info.antet.note}</div>}
        </div>
      )}
    </div>
  );
}
