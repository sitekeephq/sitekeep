import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SearchNameFieldDto, SearchNameFieldsDto } from "@sitekeep/shared";
import { documentsApi } from "../api";

/** "01 — Kaba İnşaat": the code with its label from the standard's code list. */
const valueText = (f: SearchNameFieldDto, code: string) => {
  const label = f.values.find((v) => v.code === code)?.label;
  return label ? `${code} — ${label}` : code;
};

/**
 * Naming standard fields as filters (#191 B7): one row per field of the project's standards
 * (Alan, Disiplin, Doküman Tipi, Aşama…). Codes picked in one field are ORed, fields ANDed.
 * Nothing is shown when the project has no naming standard.
 */
export function NameFieldFilters({
  projectId,
  value,
  onChange,
}: {
  projectId: string;
  value: Record<string, string[]> | undefined;
  onChange(next: Record<string, string[]> | undefined): void;
}) {
  const { t } = useTranslation("documents");
  const [data, setData] = useState<SearchNameFieldsDto | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    documentsApi
      .searchNameFields(projectId, ctl.signal)
      .then(setData)
      .catch(() => setData(null)); // the panel works without these filters
    return () => ctl.abort();
  }, [projectId]);

  const codes = value ?? {};
  const fields = data?.fields ?? [];
  // Fields of a saved search that the project no longer has still show (and can be removed).
  const known = new Set(fields.map((f) => f.name));
  const extra: SearchNameFieldDto[] = Object.keys(codes)
    .filter((n) => !known.has(n))
    .map((n) => ({ name: n, type: "text", values: [] }));
  const all = [...fields, ...extra];
  if (!all.length) return null;

  const setField = (name: string, list: string[]) => {
    const next = { ...codes };
    if (list.length) next[name] = list;
    else delete next[name];
    onChange(Object.keys(next).length ? next : undefined);
  };

  return (
    <div className="search-panel-field" data-testid="filter-name-fields">
      <label title={t("searchPanel.filters.nameFieldsHint")}>{t("searchPanel.filters.nameFields")}</label>
      {all.map((f) => {
        const picked = codes[f.name] ?? [];
        const rest = f.values.filter((v) => !picked.includes(v.code));
        return (
          <div key={f.name} className="row wrap" style={{ gap: 6, marginBottom: 6 }} data-testid={`name-field-${f.name}`}>
            <span className="small" style={{ minWidth: 90 }}>
              {f.name}
            </span>
            {picked.map((c) => (
              <button key={c} type="button" className="active small" aria-pressed onClick={() => setField(f.name, picked.filter((x) => x !== c))}>
                {valueText(f, c)} ✕
              </button>
            ))}
            {rest.length > 0 && (
              <select
                className="small"
                aria-label={f.name}
                value=""
                style={{ width: "auto", maxWidth: 220 }}
                onChange={(e) => e.target.value && setField(f.name, [...picked, e.target.value])}
              >
                <option value="">{t("searchPanel.filters.nameFieldAdd")}</option>
                {rest.map((v) => (
                  <option key={v.code} value={v.code}>
                    {valueText(f, v.code)}
                  </option>
                ))}
              </select>
            )}
          </div>
        );
      })}
      {!!data?.pending && <span className="muted small">{t("searchPanel.filters.nameFieldsPending", { count: data.pending })}</span>}
    </div>
  );
}
