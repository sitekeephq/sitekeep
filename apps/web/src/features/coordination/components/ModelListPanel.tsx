/**
 * The model list of Model Görüntüleyici's IFC (OpenBIM) tab (docs/features/VIEWERS.md#model-list): search, filter
 * chips, folder groups with a tri-state checkbox, "Tümü / Hiçbiri", per-model load errors with "Tekrar dene", and
 * "Yeniden dönüştür" on a failed conversion for project administrators. The open models are `?v=`, the search and
 * filters are in the address too (model-list.ts), the closed folders in this tab's session.
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { formatDate, type ModelVersion } from "../../../shared/api/api";
import { useAsk } from "../../../shared/ui/Ask";
import { documentsApi } from "../../documents/api";
import { ModelGeometryBadge } from "../../documents/components/ModelGeometryBadge";
import {
  BULK_CONFIRM_ABOVE,
  MODEL_STATUSES,
  NO_FILTERS,
  activeFilterCount,
  disciplineOf,
  folderLeaf,
  groupByFolder,
  matchesModel,
  modelType,
  readModelFilters,
  readPanelMemory,
  readVersions,
  rememberPanel,
  selectionState,
  statusKey,
  toggleIds,
  writeModelFilters,
  writeVersions,
  type DisciplineField,
  type ModelFilters,
} from "../model-list";
import { DateInput } from "../../../shared/ui/DateInput";

/** Why an open model could not be shown: "missing" = it is gone (deleted, moved away), "failed" = download or drawing. */
export interface ModelLoadError {
  kind: "missing" | "failed";
  detail: string;
}

export function ModelListPanel({
  projectId,
  models,
  loadErrors,
  disciplines,
  isProjectAdmin,
  onRetry,
  onListChanged,
  compareFor,
}: {
  projectId: string;
  /** Latest version of each model file; null while loading. */
  models: ModelVersion[] | null;
  loadErrors: Record<string, ModelLoadError>;
  /** The naming standards' discipline / role fields; empty: no discipline filter. */
  disciplines: DisciplineField[];
  isProjectAdmin: boolean;
  onRetry(versionId: string): void;
  /** Something changed on the server (a conversion queued): reload the list. */
  onListChanged(): void;
  /** "⇄" on a row: the file has more versions to compare. */
  compareFor(model: ModelVersion): (() => void) | undefined;
}) {
  const { t } = useTranslation(["coordination", "common", "documents"]);
  const { confirm } = useAsk();
  const [params, setParams] = useSearchParams();
  const requested = useMemo(() => readVersions(params), [params]);
  const filters = useMemo(() => readModelFilters(params), [params]);
  const [qDraft, setQDraft] = useState(filters.q);
  const [collapsed, setCollapsed] = useState<string[]>(() => readPanelMemory(projectId).collapsed);
  const [moreOpen, setMoreOpen] = useState(() => activeFilterCount({ ...filters, status: [] }) > 0);
  // A retried model immediately leaves the failed-only filter. Keep its confirmation outside the row.
  const [queued, setQueued] = useState<ModelVersion | null>(null);
  useEffect(() => {
    if (!queued) return;
    const timer = window.setTimeout(() => setQueued(null), 6000);
    return () => window.clearTimeout(timer);
  }, [queued]);

  const [rowNote, setRowNote] = useState<Record<string, string>>({});

  // The address may change from elsewhere (back button, "Temizle"): the search box follows.
  const writtenQ = useRef(filters.q);
  useEffect(() => {
    if (filters.q !== writtenQ.current) setQDraft(filters.q);
    writtenQ.current = filters.q;
  }, [filters.q]);
  // Typing writes the address a moment later (replacing the entry, not adding one per letter).
  useEffect(() => {
    if (qDraft === filters.q) return;
    const timer = setTimeout(() => {
      writtenQ.current = qDraft;
      setParams((p) => writeModelFilters(p, { ...readModelFilters(p), q: qDraft }), { replace: true });
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDraft]);

  function setFilters(next: ModelFilters) {
    setParams((p) => writeModelFilters(p, next), { replace: true });
  }

  function setVersions(update: (current: string[]) => string[]) {
    // Computed from the address at the time of the update: quick clicks do not undo each other.
    setParams((p) => writeVersions(p, update(readVersions(p))));
  }

  const disciplineByModel = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const m of models ?? []) out[m.id] = disciplines.length ? disciplineOf(m.fileName, disciplines) : null;
    return out;
  }, [models, disciplines]);
  const all = models ?? [];
  const visible = all.filter((m) => matchesModel(m, filters, (x) => disciplineByModel[x.id] ?? null));
  const groups = groupByFolder(visible);
  const types = [...new Set(all.map((m) => modelType(m.fileName)))].sort();
  const folders = groupByFolder(all).map((g) => ({ id: g.folderId, path: g.path }));
  const disciplineCodes = [...new Set(Object.values(disciplineByModel).filter((d): d is string => !!d))].sort();
  const disciplineLabels = Object.assign({}, ...disciplines.map((d) => d.labels)) as Record<string, string>;
  const statusCount = (s: string) => all.filter((m) => statusKey(m.derivativeStatus) === s).length;
  const searching = !!filters.q.trim();
  const moreCount = activeFilterCount({ ...filters, status: [] });

  // Collapsed folders are kept for this tab (with the scroll position the page keeps).
  useEffect(() => {
    rememberPanel(projectId, { ...readPanelMemory(projectId), collapsed });
  }, [collapsed, projectId]);

  async function open(ids: string[], on: boolean) {
    if (on) {
      const adding = ids.filter((id) => !requested.includes(id));
      if (adding.length > BULK_CONFIRM_ABOVE) {
        const ok = await confirm({
          title: t("viewer.list.bulkTitle", { n: adding.length }),
          message: t("viewer.list.bulkBody", { n: adding.length }),
          confirmLabel: t("viewer.list.bulkConfirm", { n: adding.length }),
        });
        if (!ok) return;
      }
    }
    setVersions((cur) => toggleIds(cur, ids, on));
  }

  const readyIds = (list: ModelVersion[]) => list.filter((m) => m.derivativeStatus === "ready").map((m) => m.id);
  const visibleReady = readyIds(visible);

  async function convertAgain(m: ModelVersion) {
    setQueued(null);
    setRowNote((n) => ({ ...n, [m.id]: "" }));
    try {
      await documentsApi.convertAgain(projectId, m.id);
      setQueued(m);
      onListChanged();
    } catch (e) {
      setRowNote((n) => ({ ...n, [m.id]: (e as Error).message }));
    }
  }

  const toggleStatus = (s: (typeof MODEL_STATUSES)[number]) =>
    setFilters({ ...filters, status: filters.status.includes(s) ? filters.status.filter((x) => x !== s) : [...filters.status, s] });
  const toggleIn = (key: "types" | "disciplines", v: string) =>
    setFilters({ ...filters, [key]: filters[key].includes(v) ? filters[key].filter((x) => x !== v) : [...filters[key], v] });

  return (
    <div className="model-list" data-testid="model-list">
      {queued && (
        <div role="status" className="muted small" style={{ overflowWrap: "anywhere" }}>
          {queued.fileName} · {t("viewer.list.reconvertQueued")}
        </div>
      )}
      <div className="model-list-tools">
        <input
          type="search"
          className="model-list-search"
          value={qDraft}
          onChange={(e) => setQDraft(e.target.value)}
          placeholder={t("viewer.list.searchPlaceholder")}
          aria-label={t("viewer.list.searchLabel")}
          data-tour="viewer-model-search"
        />
        <div className="model-list-chips" role="group" aria-label={t("viewer.list.statusLabel")}>
          {MODEL_STATUSES.map((s) => (
            <button key={s} type="button" className="chip small" aria-pressed={filters.status.includes(s)} onClick={() => toggleStatus(s)}>
              {t(`viewer.list.status.${s}`)} <span className="muted">{statusCount(s)}</span>
            </button>
          ))}
          <button type="button" className="chip small" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
            {moreCount ? t("viewer.list.filtersCount", { n: moreCount }) : t("viewer.list.filters")}
          </button>
        </div>
        {moreOpen && (
          <div className="model-list-more">
            {types.length > 1 && (
              <div className="model-list-chips" role="group" aria-label={t("viewer.list.typeLabel")}>
                <span className="muted small">{t("viewer.list.typeLabel")}</span>
                {types.map((x) => (
                  <button key={x} type="button" className="chip small" aria-pressed={filters.types.includes(x)} onClick={() => toggleIn("types", x)}>
                    {x.toUpperCase()}
                  </button>
                ))}
              </div>
            )}
            {disciplineCodes.length > 0 && (
              <div className="model-list-chips" role="group" aria-label={t("viewer.list.disciplineLabel")} data-testid="model-list-discipline">
                <span className="muted small">{t("viewer.list.disciplineLabel")}</span>
                {disciplineCodes.map((x) => (
                  <button
                    key={x}
                    type="button"
                    className="chip small"
                    aria-pressed={filters.disciplines.includes(x)}
                    title={disciplineLabels[x]}
                    onClick={() => toggleIn("disciplines", x)}
                  >
                    {disciplineLabels[x] ? `${x} · ${disciplineLabels[x]}` : x}
                  </button>
                ))}
              </div>
            )}
            <label className="model-list-field">
              <span className="muted small">{t("viewer.list.folderLabel")}</span>
              <select
                value={filters.folders[0] ?? ""}
                onChange={(e) => setFilters({ ...filters, folders: e.target.value ? [e.target.value] : [] })}
              >
                <option value="">{t("viewer.list.allFolders")}</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.path}
                  </option>
                ))}
              </select>
            </label>
            <div className="model-list-field">
              <span className="muted small">{t("viewer.list.dateLabel")}</span>
              <div className="model-list-dates">
                <DateInput
                  aria-label={t("viewer.list.dateFrom")}
                  value={filters.from ?? ""}
                  onChange={(v) => setFilters({ ...filters, from: v || null })}
                />
                <span aria-hidden="true">–</span>
                <DateInput
                  aria-label={t("viewer.list.dateTo")}
                  value={filters.to ?? ""}
                  onChange={(v) => setFilters({ ...filters, to: v || null })}
                />
              </div>
            </div>
          </div>
        )}
        <div className="model-list-bar">
          <span className="muted small" data-testid="model-list-count">
            {t("viewer.list.shown", { shown: visible.length, total: all.length })}
          </span>
          {(searching || activeFilterCount(filters) > 0) && (
            <button type="button" className="ghost small" onClick={() => setFilters(NO_FILTERS)}>
              {t("viewer.list.clear")}
            </button>
          )}
          <span className="spacer" />
          <button
            type="button"
            className="small"
            title={t("viewer.list.allHint")}
            disabled={!visibleReady.length || visibleReady.every((id) => requested.includes(id))}
            onClick={() => void open(visibleReady, true)}
          >
            {t("viewer.list.all")}
          </button>
          <button
            type="button"
            className="small"
            title={t("viewer.list.noneHint")}
            disabled={!visible.some((m) => requested.includes(m.id))}
            onClick={() => void open(visible.map((m) => m.id), false)}
          >
            {t("viewer.list.none")}
          </button>
        </div>
      </div>
      {models?.length === 0 && <p className="muted small">{t("viewer.noModels")}</p>}
      {!!models?.length && !visible.length && <p className="muted small">{t("viewer.list.noMatch")}</p>}
      {groups.map((g) => {
        const ids = readyIds(g.models);
        const state = selectionState(ids, requested);
        const closed = !searching && collapsed.includes(g.path);
        const leaf = folderLeaf(g.path);
        return (
          <section key={g.path} className="model-group" data-folder={g.folderId}>
            <div className="model-group-head">
              <TriStateBox
                state={state}
                disabled={!ids.length}
                label={t("viewer.list.folderToggle", { folder: leaf })}
                onChange={(on) => void open(ids, on)}
              />
              <button
                type="button"
                className="ghost small model-group-name"
                aria-expanded={!closed}
                title={g.path}
                onClick={() => setCollapsed((c) => (c.includes(g.path) ? c.filter((x) => x !== g.path) : [...c, g.path]))}
              >
                <span aria-hidden="true">{closed ? "▸" : "▾"}</span> {leaf} <span className="muted">({g.models.length})</span>
              </button>
            </div>
            {!closed &&
              g.models.map((m) => (
                <ModelRow
                  key={m.id}
                  model={m}
                  checked={requested.includes(m.id)}
                  loadError={loadErrors[m.id] ?? null}
                  note={rowNote[m.id] ?? null}
                  canReconvert={isProjectAdmin}
                  onToggle={(on) => setVersions((cur) => toggleIds(cur, [m.id], on))}
                  onRetry={() => onRetry(m.id)}
                  onReconvert={() => void convertAgain(m)}
                  onCompare={compareFor(m)}
                />
              ))}
          </section>
        );
      })}
    </div>
  );
}

function TriStateBox({ state, disabled, label, onChange }: { state: "all" | "some" | "none"; disabled: boolean; label: string; onChange(on: boolean): void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      aria-checked={state === "some" ? "mixed" : state === "all"}
      checked={state === "all"}
      disabled={disabled}
      onChange={() => onChange(state !== "all")}
      data-state={state}
    />
  );
}

function ModelRow({
  model,
  checked,
  loadError,
  note,
  canReconvert,
  onToggle,
  onRetry,
  onReconvert,
  onCompare,
}: {
  model: ModelVersion;
  checked: boolean;
  loadError: ModelLoadError | null;
  note: string | null;
  canReconvert: boolean;
  onToggle(on: boolean): void;
  onRetry(): void;
  onReconvert(): void;
  onCompare?: () => void;
}) {
  const { t } = useTranslation(["coordination", "common", "documents"]);
  const failed = model.derivativeStatus === "failed";
  const failReason = model.derivativeError?.trim() || t("viewer.list.failedNoReason");
  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    fn();
  };
  return (
    <label className={`model-item${loadError ? " load-failed" : ""}`} style={{ margin: 0, color: "inherit", fontSize: 13 }} data-version={model.id}>
      <input
        type="checkbox"
        aria-label={`${model.fileName} V${model.version}`}
        checked={checked}
        onChange={(e) => onToggle(e.target.checked)}
        disabled={model.derivativeStatus !== "ready"}
      />
      <div style={{ minWidth: 0 }}>
        <div style={{ wordBreak: "break-all" }}>{model.fileName}</div>
        <div className="muted small">
          V{model.version} · {formatDate(model.uploadedAt)}
          {model.derivativeStatus === "ready" && <ModelGeometryBadge summary={model.ifcSummary} list />}
          {model.derivativeStatus !== "ready" && (
            <span
              className={`badge ${failed ? "danger" : "warn"}`}
              style={{ marginLeft: 4 }}
              title={failed ? failReason : undefined}
              data-testid={failed ? "model-failed" : undefined}
            >
              {failed
                ? t("documents:derivative.status.failed")
                : model.derivativeStatus === "pending"
                  ? t("documents:derivative.status.pending")
                  : t("documents:derivative.status.processing")}
            </span>
          )}
          {loadError && (
            <span className="badge danger" style={{ marginLeft: 4 }} title={loadError.detail} data-testid="model-load-failed">
              {t("viewer.list.loadFailed")}
            </span>
          )}
        </div>
        {note && <div className="muted small">{note}</div>}
      </div>
      <div className="model-item-actions">
        {loadError && checked && (
          <button type="button" className="small" title={t("viewer.list.retryHint")} onClick={stop(onRetry)}>
            {t("viewer.list.retry")}
          </button>
        )}
        {failed && canReconvert && (
          <button type="button" className="ghost small" title={t("viewer.list.reconvertHint")} aria-label={t("viewer.list.reconvertHint")} onClick={stop(onReconvert)}>
            ↻
          </button>
        )}
        {onCompare && (
          <button type="button" className="ghost small" title={t("viewer.compareHint")} onClick={stop(onCompare)}>
            ⇄
          </button>
        )}
      </div>
    </label>
  );
}
