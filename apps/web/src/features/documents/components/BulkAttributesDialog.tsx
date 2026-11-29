import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { validateAttributes, type EffectiveAttributeDto, type FileDto } from "@sitekeep/shared";
import { documentsApi } from "../api";
import { AttributeInput } from "../../../shared/ui/AttributeInput";
import { Dialog } from "../../../shared/ui/Dialog";
import { LoadingSpinner } from "../../../shared/ui/LoadingIndicator";

/**
 * Grid editor for the attributes of the selected files: one row per file, one column per attribute of the
 * folder. Only cells that changed are sent (an emptied cell removes the value); "fill down" copies the first
 * row's value of a column to every row. Search results (#207) mix folders: `defsByFile` gives each file
 * the attributes of its own folder; the columns are their union and a cell of an attribute the file's
 * folder does not have is shown as "—".
 */
export function BulkAttributesDialog({
  projectId,
  files,
  defs: folderDefs,
  defsByFile,
  onClose,
  onDone,
}: {
  projectId: string;
  files: FileDto[];
  defs: EffectiveAttributeDto[];
  /** Attributes per file (files from several folders); `defs` is then ignored. */
  defsByFile?: Record<string, EffectiveAttributeDto[]>;
  onClose(): void;
  onDone(): void;
}) {
  const { t, i18n } = useTranslation(["documents", "common"]);
  // The columns: the folder's attributes, or the union (by name) of every file's.
  const defs = useMemo(() => {
    if (!defsByFile) return folderDefs;
    const seen = new Map<string, EffectiveAttributeDto>();
    for (const f of files) for (const d of defsByFile[f.id] ?? []) if (!seen.has(d.name)) seen.set(d.name, d);
    return [...seen.values()];
  }, [defsByFile, folderDefs, files]);
  const defsOf = (f: FileDto): EffectiveAttributeDto[] => (defsByFile ? (defsByFile[f.id] ?? []) : folderDefs);
  const has = (f: FileDto, name: string) => defsOf(f).some((d) => d.name === name);
  const initial = useMemo(() => Object.fromEntries(files.map((f) => [f.id, { ...f.attributes }])), [files]);
  const [values, setValues] = useState<Record<string, Record<string, string>>>(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<number | null>(null);

  const set = (id: string, name: string, v: string) => setValues((s) => ({ ...s, [id]: { ...s[id], [name]: v } }));
  const changedOf = (f: FileDto): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const d of defsOf(f)) {
      const now = (values[f.id]?.[d.name] ?? "").trim();
      const before = (initial[f.id]?.[d.name] ?? "").trim();
      if (now !== before) out[d.name] = now;
    }
    return out;
  };
  const dirty = files.filter((f) => Object.keys(changedOf(f)).length > 0);
  const problems = (f: FileDto) => {
    const own = Object.fromEntries(Object.entries(values[f.id] ?? {}).filter(([, v]) => v.trim()));
    return validateAttributes(defsOf(f), own, { partial: true, lang: i18n.language }).map((e) => e.message);
  };
  const invalid = dirty.some((f) => problems(f).length > 0);

  function fillDown(name: string) {
    const from = files.find((f) => has(f, name));
    const first = from ? (values[from.id]?.[name] ?? "") : "";
    setValues((s) => Object.fromEntries(files.map((f) => [f.id, has(f, name) ? { ...s[f.id], [name]: first } : s[f.id]!])));
  }

  async function save() {
    setBusy(true);
    setFailed({});
    const errors: Record<string, string> = {};
    let ok = 0;
    for (const f of dirty) {
      try {
        await documentsApi.updateFile(projectId, f.id, { attributes: changedOf(f) });
        ok++;
      } catch (e) {
        errors[f.id] = (e as Error).message;
      }
    }
    setBusy(false);
    setFailed(errors);
    setSaved(ok);
    if (ok) onDone();
    if (!Object.keys(errors).length) onClose();
  }

  return (
    <Dialog title={t("bulk.attributesTitle", { count: files.length })} onClose={() => !busy && onClose()} wide>
      {!defs.length ? (
        <p className="muted">{t("bulk.noAttributes")}</p>
      ) : (
        <>
          <p className="muted small">{t("bulk.attributesHint")}</p>
          <div className="bulk-grid-wrap">
            <table className="bulk-grid" data-testid="bulk-attributes-grid">
              <thead>
                <tr>
                  <th>{t("common:fields.file")}</th>
                  {defs.map((d) => (
                    <th key={d.id}>
                      {d.name}
                      {d.required && <span style={{ color: "var(--danger)" }}> *</span>}
                      {files.length > 1 && (
                        <button type="button" className="ghost small" title={t("bulk.fillDownHint")} onClick={() => fillDown(d.name)}>
                          {t("bulk.fillDown")}
                        </button>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.id}>
                    <td className="mono">
                      {f.name}
                      {defsByFile && "folderPath" in f && <div className="muted small">{String((f as FileDto & { folderPath?: string }).folderPath ?? "")}</div>}
                      {failed[f.id] && <div className="error small">{failed[f.id]}</div>}
                      {!failed[f.id] && changedOf(f) && problems(f).length > 0 && Object.keys(changedOf(f)).length > 0 && (
                        <div className="error small">{problems(f).join(" ")}</div>
                      )}
                    </td>
                    {defs.map((d) => {
                      const own = defsOf(f).find((x) => x.name === d.name);
                      return (
                        <td key={d.id}>
                          {own ? (
                            <AttributeInput def={own} value={values[f.id]?.[d.name] ?? ""} onChange={(v) => set(f.id, d.name, v)} />
                          ) : (
                            <span className="muted" title={t("bulk.notInFolder")}>
                              —
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {saved !== null && Object.keys(failed).length > 0 && (
        <p className="error small">{t("bulk.savedPartial", { saved, failed: Object.keys(failed).length })}</p>
      )}
      <div className="dialog-actions">
        <button disabled={busy} onClick={onClose}>
          {t("common:actions.cancel")}
        </button>
        <button className="primary" disabled={busy || !dirty.length || invalid} data-testid="bulk-attributes-save" onClick={() => void save()}>
          {busy ? <LoadingSpinner className="small" /> : t("bulk.saveFiles", { count: dirty.length })}
        </button>
      </div>
    </Dialog>
  );
}
