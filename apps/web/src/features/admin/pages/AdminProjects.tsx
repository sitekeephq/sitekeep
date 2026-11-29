/**
 * Administration -> Projects (#207 P2): every project with its members, archive / unarchive, and the
 * company's project template library (docs/features/PROJECT_TEMPLATES.md#company-library).
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { AdminProjectDto } from "@sitekeep/shared";
import { api, formatDay } from "../../../shared/api/api";
import { useAsk } from "../../../shared/ui/Ask";
import { Dialog } from "../../../shared/ui/Dialog";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";
import { useLoad } from "../../../app/context/project";

type Status = "active" | "archived" | "all";

export function AdminProjectsSection() {
  const { t } = useTranslation(["admin", "common"]);
  const { confirm } = useAsk();
  const [status, setStatus] = useState<Status>("active");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const { data: rows, error, reload } = useLoad(() => api.adminProjects({ q: debounced, status }), [debounced, status]);

  async function toggle(p: AdminProjectDto) {
    const ok = await confirm({
      title: t(p.archived ? "projects.unarchive.title" : "projects.archive.title"),
      message: t(p.archived ? "projects.unarchive.message" : "projects.archive.message", { name: p.name }),
      confirmLabel: t(p.archived ? "projects.unarchive.action" : "projects.archive.action"),
    });
    if (!ok) return;
    setBusy(p.id);
    setMsg(null);
    try {
      await (p.archived ? api.unarchiveProject(p.id) : api.archiveProject(p.id));
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack" data-testid="admin-projects">
      <section className="panel-box stack">
        <h2>{t("projects.title")}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          {t("projects.help")}
        </p>
        <div className="row wrap" style={{ gap: 8 }}>
          <input
            type="search"
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("projects.searchPlaceholder")}
            aria-label={t("projects.searchLabel")}
          />
          <label className="row" style={{ gap: 6 }}>
            <span className="small">{t("projects.statusLabel")}</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as Status)} style={{ width: "auto" }} data-testid="admin-projects-status">
              <option value="active">{t("projects.status.active")}</option>
              <option value="archived">{t("projects.status.archived")}</option>
              <option value="all">{t("projects.status.all")}</option>
            </select>
          </label>
        </div>
        {(error || msg) && (
          <p className="error" role="alert">
            {msg ?? error}
          </p>
        )}
        <table className="data-table phone-cards">
          <thead>
            <tr>
              <th>{t("projects.columns.project")}</th>
              <th style={{ width: 120 }}>{t("projects.columns.status")}</th>
              <th style={{ width: 110 }}>{t("projects.columns.members")}</th>
              <th style={{ width: 130 }}>{t("projects.columns.created")}</th>
              <th style={{ width: 130 }} aria-label={t("projects.columns.actions")} />
            </tr>
          </thead>
          <tbody>
            {rows?.map((p) => (
              <tr key={p.id} data-testid={`admin-project-${p.code}`}>
                <td className="pc-title">
                  {p.archived ? <strong>{p.name}</strong> : <Link to={`/projects/${p.id}/files`}>{p.name}</Link>}
                  <div className="muted small">{p.code}</div>
                </td>
                <td data-label={t("projects.columns.status")}>
                  {p.archived ? (
                    <span className="status">{t("projects.status.archived")}</span>
                  ) : p.closedAt ? (
                    <span className="status">{t("projects.status.closed")}</span>
                  ) : (
                    <span className="status ok">{t("projects.status.active")}</span>
                  )}
                </td>
                <td data-label={t("projects.columns.members")}>{p.memberCount}</td>
                <td className="muted" data-label={t("projects.columns.created")}>
                  {formatDay(p.createdAt.slice(0, 10))}
                </td>
                <td className="pc-actions">
                  <button disabled={busy === p.id} onClick={() => void toggle(p)} aria-label={t(p.archived ? "projects.unarchive.label" : "projects.archive.label", { name: p.name })}>
                    {t(p.archived ? "projects.unarchive.action" : "projects.archive.action")}
                  </button>
                </td>
              </tr>
            ))}
            {rows && rows.length === 0 && (
              <tr>
                <td colSpan={5} className="empty-cell">
                  {t("projects.empty")}
                </td>
              </tr>
            )}
            {!rows && !error && (
              <tr>
                <td colSpan={5} className="empty-cell">
                  <LoadingIndicator compact />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      <TemplateLibrary />
    </div>
  );
}

/** The company's project template library: save a project as a template, rename, delete. */
function TemplateLibrary() {
  const { t } = useTranslation(["admin", "common"]);
  const { confirm } = useAsk();
  const { data: list, error, reload } = useLoad(() => api.projectTemplateLibrary(), []);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string; description: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function remove(id: string, name: string) {
    const ok = await confirm({ title: t("templates.delete.title"), message: t("templates.delete.message", { name }), danger: true, confirmLabel: t("common:actions.delete") });
    if (!ok) return;
    setMsg(null);
    try {
      await api.deleteProjectTemplate(id);
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <section className="panel-box stack" data-testid="template-library">
      <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
        <h2 style={{ margin: 0 }}>{t("templates.title")}</h2>
        <button className="primary" onClick={() => setSaving(true)}>
          {t("templates.save.open")}
        </button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {t("templates.help")}
      </p>
      {(error || msg) && (
        <p className="error" role="alert">
          {msg ?? error}
        </p>
      )}
      <table className="data-table phone-cards">
        <thead>
          <tr>
            <th>{t("templates.columns.name")}</th>
            <th style={{ width: 150 }}>{t("templates.columns.source")}</th>
            <th style={{ width: 130 }}>{t("templates.columns.contents")}</th>
            <th style={{ width: 130 }}>{t("templates.columns.created")}</th>
            <th style={{ width: 200 }} aria-label={t("projects.columns.actions")} />
          </tr>
        </thead>
        <tbody>
          {list?.map((tpl) => (
            <tr key={tpl.id} data-testid={`project-template-${tpl.name}`}>
              <td className="pc-title">
                <strong>{tpl.name}</strong>
                {tpl.description && <div className="muted small">{tpl.description}</div>}
              </td>
              <td data-label={t("templates.columns.source")}>{tpl.sourceProjectCode ?? t("common:dash")}</td>
              <td className="muted small" data-label={t("templates.columns.contents")}>
                {t("templates.counts", { folders: tpl.summary.counts.folders, workflows: tpl.summary.counts.workflows })}
              </td>
              <td className="muted" data-label={t("templates.columns.created")}>
                {formatDay(tpl.createdAt.slice(0, 10))}
              </td>
              <td className="pc-actions">
                <div className="row" style={{ gap: 6 }}>
                  <button onClick={() => setEditing({ id: tpl.id, name: tpl.name, description: tpl.description ?? "" })} aria-label={t("templates.edit.label", { name: tpl.name })}>
                    {t("common:actions.edit")}
                  </button>
                  <button className="danger" onClick={() => void remove(tpl.id, tpl.name)} aria-label={t("templates.delete.label", { name: tpl.name })}>
                    {t("common:actions.delete")}
                  </button>
                </div>
              </td>
            </tr>
          ))}
          {list && list.length === 0 && (
            <tr>
              <td colSpan={5} className="empty-cell">
                {t("templates.empty")}
              </td>
            </tr>
          )}
          {!list && !error && (
            <tr>
              <td colSpan={5} className="empty-cell">
                <LoadingIndicator compact />
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {saving && (
        <SaveTemplateDialog
          onClose={() => setSaving(false)}
          onSaved={() => {
            setSaving(false);
            reload();
          }}
        />
      )}
      {editing && (
        <EditTemplateDialog
          value={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </section>
  );
}

function SaveTemplateDialog({ onClose, onSaved }: { onClose(): void; onSaved(): void }) {
  const { t } = useTranslation(["admin", "common"]);
  const { data: projects } = useLoad(() => api.adminProjects({ status: "active" }), []);
  const [source, setSource] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = useMemo(() => projects?.find((p) => p.id === source), [projects, source]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.saveProjectTemplate({ sourceProjectId: source, name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}) });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Dialog title={t("templates.save.title")} onClose={() => !busy && onClose()}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>
          {t("templates.save.hint")}
        </p>
        <label className="stack" style={{ gap: 4 }}>
          <span>{t("templates.save.project")}</span>
          <select
            value={source}
            data-testid="template-source"
            onChange={(e) => {
              setSource(e.target.value);
              const p = projects?.find((x) => x.id === e.target.value);
              if (p && !name) setName(p.name);
            }}
          >
            <option value="">{t("templates.save.chooseProject")}</option>
            {projects?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} - {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <span>{t("templates.save.name")}</span>
          <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} data-testid="template-name" />
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <span>{t("templates.save.description")}</span>
          <textarea value={description} maxLength={2000} rows={3} onChange={(e) => setDescription(e.target.value)} />
        </label>
        {chosen && <p className="muted small">{t("templates.save.noFiles", { code: chosen.code })}</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button onClick={onClose} disabled={busy}>
            {t("common:actions.cancel")}
          </button>
          <button className="primary" disabled={busy || !source || !name.trim()} onClick={() => void save()} data-testid="template-save">
            {t("common:actions.save")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function EditTemplateDialog({ value, onClose, onSaved }: { value: { id: string; name: string; description: string }; onClose(): void; onSaved(): void }) {
  const { t } = useTranslation(["admin", "common"]);
  const [name, setName] = useState(value.name);
  const [description, setDescription] = useState(value.description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.updateProjectTemplate(value.id, { name: name.trim(), description: description.trim() || null });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("templates.edit.title")} onClose={() => !busy && onClose()}>
      <div className="stack">
        <label className="stack" style={{ gap: 4 }}>
          <span>{t("templates.save.name")}</span>
          <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <span>{t("templates.save.description")}</span>
          <textarea value={description} maxLength={2000} rows={3} onChange={(e) => setDescription(e.target.value)} />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button onClick={onClose} disabled={busy}>
            {t("common:actions.cancel")}
          </button>
          <button className="primary" disabled={busy || !name.trim()} onClick={() => void save()}>
            {t("common:actions.save")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
