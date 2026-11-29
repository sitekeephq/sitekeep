import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SearchFacetValue, SearchNameFieldDto, SearchNameFieldsDto } from "@sitekeep/shared";
import { documentsApi } from "../api";
import { MultiSelect } from "./MultiSelect";

/** "01 — Kaba İnşaat": the code with its label from the standard's code list. */
const valueText = (f: SearchNameFieldDto, code: string) => {
  const label = f.values.find((v) => v.code === code)?.label;
  return label ? `${code} — ${label}` : code;
};

/**
 * Naming standard fields as filters (#191 B7): one row per field of the project's standards
 * (Alan, Disiplin, Doküman Tipi, Aşama…), each a multi-select with counts. Codes picked in one
 * field are ORed, fields ANDed.
 * Nothing is shown when the project has no naming standard.
 */
export function NameFieldFilters({
  projectId,
  value,
  counts,
  onChange,
}: {
  projectId: string;
  value: Record<string, string[]> | undefined;
  /** Facet counts per field (codes found in scope); without them every code of the list is offered. */
  counts?: Record<string, SearchFacetValue[]>;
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
        const found = counts?.[f.name];
        // With counts: the codes found in scope (and those of the standard's list, at 0, are hidden).
        const options = found
          ? [
              ...found.map((c) => ({ value: c.value, label: valueText(f, c.value), count: c.count })),
              ...f.values.filter((v) => !found.some((c) => c.value === v.code)).map((v) => ({ value: v.code, label: valueText(f, v.code), count: 0 })),
            ]
          : f.values.map((v) => ({ value: v.code, label: valueText(f, v.code), count: counts ? 0 : undefined }));
        return (
          <div key={f.name} data-testid={`name-field-${f.name}`}>
            <MultiSelect label={f.name} options={options} selected={codes[f.name]} onChange={(list) => setField(f.name, list ?? [])} />
          </div>
        );
      })}
      {!!data?.pending && <span className="muted small">{t("searchPanel.filters.nameFieldsPending", { count: data.pending })}</span>}
    </div>
  );
}
