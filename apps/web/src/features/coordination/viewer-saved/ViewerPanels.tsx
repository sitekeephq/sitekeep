/**
 * The 3D viewer's model tree, element search (with selection sets) and saved views (#207), from
 * @sitekeephq/bim-viewer 0.7.0, with the project's server store instead of the browser: saved views and
 * selection sets are project records shared privately, with the project or with roles / firms
 * (packages/shared coordination/viewer-saved.ts), opened by `?view=<id>` links.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueViewpoint, ViewerShareVisibility, ViewerSavedViewDto, ViewerSelectionSetDto } from "@sitekeep/shared";
import type { ViewerEngine } from "@sitekeephq/bim-viewer";
import { ModelTreePanel, SavedViewsPanel, ViewerSearchPanel, type SavedViewsStore, type SelectionSet } from "@sitekeephq/bim-viewer/react";
import { api } from "../../../shared/api/api";
import { Dialog } from "../../../shared/ui/Dialog";
import { useProject } from "../../../app/context/project";
import { viewerSavedApi } from "./api";

export type ViewerToolPanel = "tree" | "search" | "views";

/** Server-backed selection sets for ViewerSearchPanel (new sets are private until shared). */
export function useServerSelectionSets(projectId: string, loadedIds: readonly string[]) {
  const [rows, setRows] = useState<ViewerSelectionSetDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      viewerSavedApi.sets(projectId).then(
        (r) => {
          setRows(r);
          setError(null);
        },
        (e: Error) => setError(e.message),
      ),
    [projectId],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  const sets: SelectionSet[] = useMemo(() => rows.map((r) => ({ id: r.id, name: r.name, guids: r.guids })), [rows]);
  return {
    rows,
    error,
    reload,
    sets,
    onSaveSet: async (name: string, guids: string[]) => {
      const row = await viewerSavedApi.createSet(projectId, { name, guids, versionIds: [...loadedIds], visibility: "private" });
      setRows((cur) => [...cur, row]);
    },
    onDeleteSet: async (id: string) => {
      await viewerSavedApi.removeSet(projectId, id);
      setRows((cur) => cur.filter((r) => r.id !== id));
    },
  };
}

/** SavedViewsStore on the project's server (new views are shared with the project; the owner narrows it). */
export function serverViewStore(projectId: string, onChanged: () => void): SavedViewsStore {
  return {
    list: async () => (await viewerSavedApi.views(projectId)).map((v) => ({ id: v.id, name: v.name, viewpoint: v.viewpoint })),
    save: async (name: string, viewpoint: IssueViewpoint) => {
      const v = await viewerSavedApi.createView(projectId, { name, viewpoint, visibility: "project" });
      onChanged();
      return { id: v.id, name: v.name, viewpoint: v.viewpoint };
    },
    remove: async (id: string) => {
      await viewerSavedApi.removeView(projectId, id);
      onChanged();
    },
  };
}

export function ViewerToolPanels({
  panel,
  engine,
  loaded,
  ready,
  activeViewId,
  classLabel,
  onActiveView,
  onShare,
  onClose,
}: {
  panel: ViewerToolPanel;
  engine: ViewerEngine | null;
  loaded: readonly string[];
  /** The models of the current view are loaded. */
  ready: boolean;
  activeViewId: string | null;
  classLabel(category: string): string;
  onActiveView(id: string | null): void;
  onShare(): void;
  onClose(): void;
}) {
  const { t } = useTranslation("coordination");
  const project = useProject();
  const [tick, setTick] = useState(0);
  const store = useMemo(() => serverViewStore(project.id, () => setTick((n) => n + 1)), [project.id]);
  const sets = useServerSelectionSets(project.id, loaded);
  void tick;
  return (
    <div className="viewer-tool-panel" data-testid={`viewer-panel-${panel}`}>
      {panel === "tree" && <ModelTreePanel engine={engine} loadedIds={loaded} classLabel={classLabel} onClose={onClose} />}
      {panel === "search" && (
        <ViewerSearchPanel engine={engine} loadedIds={loaded} classLabel={classLabel} sets={sets.sets} onSaveSet={sets.onSaveSet} onDeleteSet={sets.onDeleteSet} onClose={onClose} />
      )}
      {panel === "views" && (
        <>
          <SavedViewsPanel
            engine={engine}
            loaded={ready}
            store={store}
            activeId={activeViewId}
            onActiveChange={onActiveView}
            linkFor={(id) => {
              const url = new URL(window.location.href);
              url.searchParams.delete("set");
              url.searchParams.set("view", id);
              return url.toString();
            }}
            onClose={onClose}
          />
          <button type="button" className="small viewer-share-btn" onClick={onShare}>
            {t("viewerSaved.share.open")}
          </button>
        </>
      )}
      {panel === "search" && sets.error && (
        <p className="error small" role="alert">
          {sets.error}
        </p>
      )}
    </div>
  );
}

type Row = (ViewerSavedViewDto | ViewerSelectionSetDto) & { kind: "view" | "set" };

/**
 * "Paylaşım": who sees each saved view and selection set the user may change (owner or project
 * administrator): only me, the project, or chosen project roles and firms.
 */
export function ViewerSharingDialog({ onClose }: { onClose(): void }) {
  const { t } = useTranslation(["coordination", "common"]);
  const project = useProject();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [roles, setRoles] = useState<{ id: string; name: string }[]>([]);
  const [firms, setFirms] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([viewerSavedApi.views(project.id), viewerSavedApi.sets(project.id)]).then(
      ([v, s]) => alive && setRows([...v.map((x) => ({ ...x, kind: "view" as const })), ...s.map((x) => ({ ...x, kind: "set" as const }))].filter((r) => r.canEdit)),
      (e: Error) => alive && setError(e.message),
    );
    api.roles(project.id).then(
      (r) => alive && setRoles(r.map((x) => ({ id: x.id, name: x.name }))),
      () => undefined,
    );
    api.projectCompanies(project.id).then(
      (c) => alive && setFirms(c.map((x) => ({ id: x.id, name: x.name }))),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [project.id]);

  async function update(row: Row, change: { visibility?: ViewerShareVisibility; roleIds?: string[]; companyIds?: string[] }) {
    const next = { visibility: change.visibility ?? row.visibility, roleIds: change.roleIds ?? row.roleIds, companyIds: change.companyIds ?? row.companyIds };
    // "Seçili roller ve firmalar" waits until at least one is chosen.
    if (next.visibility === "restricted" && !next.roleIds.length && !next.companyIds.length) {
      setRows((cur) => cur!.map((r) => (r.id === row.id ? { ...r, ...next } : r)));
      return;
    }
    setBusy(row.id);
    setError(null);
    try {
      const saved = row.kind === "view" ? await viewerSavedApi.updateView(project.id, row.id, next) : await viewerSavedApi.updateSet(project.id, row.id, next);
      setRows((cur) => cur!.map((r) => (r.id === row.id ? { ...saved, kind: row.kind } : r)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));

  return (
    <Dialog title={t("viewerSaved.share.title")} onClose={onClose} wide>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("viewerSaved.share.help")}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {rows && rows.length === 0 && <p className="muted">{t("viewerSaved.share.empty")}</p>}
      <ul className="viewer-share-list">
        {rows?.map((r) => (
          <li key={`${r.kind}:${r.id}`} data-testid={`share-${r.name}`}>
            <div className="row wrap" style={{ gap: 8 }}>
              <strong style={{ flex: 1, minWidth: 160 }}>
                {r.name} <span className="muted small">· {t(`viewerSaved.share.kind.${r.kind}`)}</span>
              </strong>
              <select
                value={r.visibility}
                disabled={busy === r.id}
                aria-label={t("viewerSaved.share.visibilityOf", { name: r.name })}
                onChange={(e) => void update(r, { visibility: e.target.value as ViewerShareVisibility })}
              >
                {(["private", "project", "restricted"] as const).map((v) => (
                  <option key={v} value={v}>
                    {t(`viewerSaved.share.visibility.${v}`)}
                  </option>
                ))}
              </select>
            </div>
            {r.visibility === "restricted" && (
              <fieldset className="viewer-share-targets">
                <legend className="small">{t("viewerSaved.share.targets")}</legend>
                {roles.map((role) => (
                  <label key={role.id} className="row small">
                    <input type="checkbox" checked={r.roleIds.includes(role.id)} disabled={busy === r.id} onChange={(e) => void update(r, { roleIds: toggle(r.roleIds, role.id, e.target.checked) })} />
                    {role.name}
                  </label>
                ))}
                {firms.map((firm) => (
                  <label key={firm.id} className="row small">
                    <input type="checkbox" checked={r.companyIds.includes(firm.id)} disabled={busy === r.id} onChange={(e) => void update(r, { companyIds: toggle(r.companyIds, firm.id, e.target.checked) })} />
                    {firm.name}
                  </label>
                ))}
                {!r.roleIds.length && !r.companyIds.length && <p className="notice small">{t("viewerSaved.share.pickTarget")}</p>}
              </fieldset>
            )}
          </li>
        ))}
      </ul>
      <div className="dialog-actions">
        <button className="primary" onClick={onClose}>
          {t("common:actions.close")}
        </button>
      </div>
    </Dialog>
  );
}
