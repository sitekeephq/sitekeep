/**
 * Yönetim → Geri Bildirim (docs/features/FEEDBACK.md): every problem report and suggestion sent from the
 * feedback panel, with filters (type, category, status, project, company, dates), search and CSV / Excel
 * export; the detail opens in a side panel with the images, the context, status, category, an internal
 * note and a GitHub issue link. Read-only for the sender: nothing here goes back to them.
 * Below: the usage count per page when Gizlilik Merkezi → Kullanım Ölçümü is on (#207 §11).
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_KINDS,
  FEEDBACK_MAX_NOTE,
  FEEDBACK_STATUSES,
  type FeedbackCategory,
  type FeedbackDetailDto,
  type FeedbackKind,
  type FeedbackListDto,
  type FeedbackStatus,
  type UsageReportDto,
} from "@sitekeep/shared";
import { get } from "../../../shared/api/client";
import { feedbackAdminApi } from "../../../shared/api/api-feedback";
import { useLoad } from "../../../app/context/project";
import { formatDate, formatNumber, formatPercent, formatSize } from "../../../shared/lib/format";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Icon } from "../../../shared/ui/Icon";
import { useAsk } from "../../../shared/ui/Ask";
import { filterQuery, statusTone } from "../../feedback/feedback-logic";
import "../../../app/layout/feedback.css";
import { DateInput } from "../../../shared/ui/DateInput";

type Filters = {
  kind?: FeedbackKind;
  category?: FeedbackCategory;
  status?: FeedbackStatus;
  projectId?: string;
  companyId?: string;
  from?: string;
  to?: string;
  q?: string;
};

export function AdminFeedbackSection() {
  return (
    <div className="stack">
      <FeedbackInbox />
      <UsageCard />
    </div>
  );
}

function StatusBadge({ status }: { status: FeedbackStatus }) {
  const { t } = useTranslation("admin");
  return <span className={`badge ${statusTone(status)}`}>{t(`feedback.status.${status}`)}</span>;
}

function initials(name: string | null): string {
  return (name ?? "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toLocaleUpperCase())
    .join("");
}

function FeedbackInbox() {
  const { t } = useTranslation("admin");
  const [params, setParams] = useSearchParams();
  const [filters, setFilters] = useState<Filters>({});
  const [search, setSearch] = useState("");
  const query = filterQuery(filters);
  const { data, error, reload } = useLoad(() => feedbackAdminApi.list(query), [query]);
  const selected = params.get("id");

  // The search box waits for a pause in typing.
  useEffect(() => {
    const h = setTimeout(() => setFilters((f) => (f.q === (search.trim() || undefined) ? f : { ...f, q: search.trim() || undefined })), 300);
    return () => clearTimeout(h);
  }, [search]);

  const select = (id: string | null) =>
    setParams(
      (p) => {
        if (id) p.set("id", id);
        else p.delete("id");
        return p;
      },
      { replace: true },
    );
  const set = <K extends keyof Filters>(k: K, v: Filters[K] | "") => setFilters((f) => ({ ...f, [k]: v || undefined }));
  const total = data ? FEEDBACK_STATUSES.reduce((n, s) => n + data.counts[s], 0) : 0;
  const filtered = Object.entries(filters).some(([, v]) => !!v);

  return (
    <div className="card stack">
      <div className="row wrap" style={{ gap: 8 }}>
        <div style={{ flex: "1 1 320px" }}>
          <h2 style={{ margin: 0 }}>{t("feedback.title")}</h2>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            {t("feedback.description")}
          </p>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <a className="btn small" href={feedbackAdminApi.exportUrl(filterQuery(filters, { format: "csv" }))} download data-testid="feedback-export-csv">
            <Icon name="download" /> CSV
          </a>
          <a className="btn small" href={feedbackAdminApi.exportUrl(filterQuery(filters, { format: "xlsx" }))} download data-testid="feedback-export-xlsx">
            <Icon name="download" /> {t("feedback.excel")}
          </a>
        </div>
      </div>
      {data && (
        <div className="fba-stats" role="group" aria-label={t("feedback.columns.status")}>
          <button type="button" className="fba-stat" aria-pressed={!filters.status} onClick={() => set("status", "")}>
            <strong>{formatNumber(total)}</strong>
            <span>{t("feedback.all")}</span>
          </button>
          {FEEDBACK_STATUSES.map((s) => (
            <button key={s} type="button" className="fba-stat" aria-pressed={filters.status === s} onClick={() => set("status", filters.status === s ? "" : s)} data-testid={`feedback-stat-${s}`}>
              <strong>{formatNumber(data.counts[s])}</strong>
              <span>{t(`feedback.status.${s}`)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="fba-filters">
        <input type="search" value={search} placeholder={t("feedback.filters.search")} aria-label={t("feedback.filters.search")} onChange={(e) => setSearch(e.target.value)} data-testid="feedback-search" />
        <select value={filters.kind ?? ""} aria-label={t("feedback.filters.kind")} onChange={(e) => set("kind", e.target.value as FeedbackKind)}>
          <option value="">{t("feedback.filters.allKinds")}</option>
          {FEEDBACK_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`feedback.kind.${k}`)}
            </option>
          ))}
        </select>
        <select value={filters.category ?? ""} aria-label={t("feedback.filters.category")} onChange={(e) => set("category", e.target.value as FeedbackCategory)}>
          <option value="">{t("feedback.filters.allCategories")}</option>
          {FEEDBACK_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(`feedback.category.${c}`)}
            </option>
          ))}
        </select>
        {!!data?.projects.length && (
          <select value={filters.projectId ?? ""} aria-label={t("feedback.filters.project")} onChange={(e) => set("projectId", e.target.value)}>
            <option value="">{t("feedback.filters.allProjects")}</option>
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </select>
        )}
        {!!data?.companies.length && (
          <select value={filters.companyId ?? ""} aria-label={t("feedback.filters.company")} onChange={(e) => set("companyId", e.target.value)}>
            <option value="">{t("feedback.filters.allCompanies")}</option>
            {data.companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <DateInput value={filters.from ?? ""} aria-label={t("feedback.filters.from")} title={t("feedback.filters.from")} onChange={(v) => set("from", v)} />
        <DateInput value={filters.to ?? ""} aria-label={t("feedback.filters.to")} title={t("feedback.filters.to")} onChange={(v) => set("to", v)} />
        {filtered && (
          <button
            type="button"
            className="ghost small"
            onClick={() => {
              setFilters({});
              setSearch("");
            }}
          >
            {t("feedback.filters.clear")}
          </button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {!data && !error && <LoadingIndicator compact />}
      {data?.items.length === 0 && <EmptyState text={filtered ? t("feedback.noMatch") : t("feedback.empty")} />}
      {!!data?.items.length && (
        <div style={{ overflowX: "auto" }}>
          <table className="fba-table" data-testid="feedback-list">
            <thead>
              <tr>
                <th>{t("feedback.columns.ref")}</th>
                <th>{t("feedback.columns.feedback")}</th>
                <th>{t("feedback.columns.user")}</th>
                <th className="fba-hide-sm">{t("feedback.columns.project")}</th>
                <th>{t("feedback.columns.status")}</th>
                <th className="fba-hide-sm">{t("feedback.columns.date")}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((f) => (
                <tr
                  key={f.id}
                  className={f.id === selected ? "selected" : undefined}
                  onClick={() => select(f.id)}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") select(f.id);
                  }}
                >
                  <td className="fb-mono small" style={{ whiteSpace: "nowrap" }}>
                    {f.ref}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                      <span className={`fba-kind ${f.kind}`}>{t(`feedback.kind.${f.kind}`)}</span>
                      <span className="badge">{t(`feedback.category.${f.category}`)}</span>
                      <span className="fba-counts">
                        {f.attachments > 0 && (
                          <span title={t("feedback.counts.images", { count: f.attachments })}>
                            <Icon name="camera" />
                            {f.attachments}
                          </span>
                        )}
                        {f.hasNote && (
                          <span title={t("feedback.note")}>
                            <Icon name="pen" />
                          </span>
                        )}
                        {f.githubUrl && (
                          <span title={f.githubUrl}>
                            <Icon name="link" />
                          </span>
                        )}
                      </span>
                    </div>
                    {f.title && <div className="fba-title" style={{ marginTop: 4 }}>{f.title}</div>}
                    <div className="fba-excerpt">{f.message}</div>
                  </td>
                  <td>
                    {f.userName ?? "—"}
                    {f.companyName && <div className="muted small">{f.companyName}</div>}
                  </td>
                  <td className="fba-hide-sm small">{f.projectCode ? <span className="mono-tag">{f.projectCode}</span> : <span className="muted">—</span>}</td>
                  <td>
                    <StatusBadge status={f.status} />
                  </td>
                  <td className="fba-hide-sm muted small" style={{ whiteSpace: "nowrap" }}>
                    {formatDate(f.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.truncated && <p className="muted small">{t("feedback.truncated")}</p>}
        </div>
      )}
      {selected && <FeedbackDetail id={selected} onClose={() => select(null)} onChanged={reload} />}
    </div>
  );
}

function FeedbackDetail({ id, onClose, onChanged }: { id: string; onClose(): void; onChanged(): void }) {
  const { t } = useTranslation("admin");
  const { confirm } = useAsk();
  const [item, setItem] = useState<FeedbackDetailDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [github, setGithub] = useState("");
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    let alive = true;
    setItem(null);
    setError(null);
    feedbackAdminApi.one(id).then(
      (d) => {
        if (!alive) return;
        setItem(d);
        setGithub(d.githubUrl ?? "");
        setNote(d.internalNote ?? "");
      },
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [id]);

  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".overlay")) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function run(fn: () => Promise<FeedbackDetailDto>) {
    setBusy(true);
    setError(null);
    try {
      const d = await fn();
      setItem(d);
      setGithub(d.githubUrl ?? "");
      setNote(d.internalNote ?? "");
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!item) return;
    const ok = await confirm({ title: t("feedback.deleteTitle", { ref: item.ref }), message: t("feedback.deleteText"), confirmLabel: t("feedback.delete"), danger: true });
    if (!ok) return;
    await feedbackAdminApi.remove(item.id);
    onChanged();
    onClose();
  }

  const ctx = item?.context ?? {};
  const contextRows: [string, string][] = item
    ? ([
        [t("feedback.context.page"), ctx.path ?? item.page],
        [t("feedback.context.project"), item.projectCode ? `${item.projectCode} — ${item.projectName ?? ""}` : "—"],
        [t("feedback.context.version"), [ctx.serverVersion, ctx.appVersion && ctx.appVersion !== ctx.serverVersion ? `web ${ctx.appVersion}` : null].filter(Boolean).join(" · ") || "—"],
        [t("feedback.context.browser"), [ctx.browser, ctx.os].filter(Boolean).join(" · ") || item.client || "—"],
        [t("feedback.context.language"), ctx.language ?? "—"],
        [t("feedback.context.screen"), ctx.screen ?? "—"],
      ] as [string, string][])
    : [];

  // In <body>: the panel is fixed to the window, whatever the page around the list does.
  return createPortal(
    <aside ref={panel} tabIndex={-1} className="fb-panel fba-detail" role="dialog" aria-label={item ? `${item.ref} ${item.title ?? ""}`.trim() : t("feedback.title")} data-testid="feedback-detail">
      <div className="fb-head">
        <div className="fb-head-text">
          <h2>{item ? item.ref : t("feedback.title")}</h2>
          {item && <p className="fb-sub">{`${t(`feedback.kind.${item.kind}`)} · ${formatDate(item.createdAt)}`}</p>}
        </div>
        {item && (
          <button type="button" className="fb-icon-btn" aria-label={t("feedback.delete")} title={t("feedback.delete")} onClick={() => void remove()}>
            <Icon name="trash" />
          </button>
        )}
        <button type="button" className="fb-icon-btn" aria-label={t("feedback.close")} onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="fb-body">
        {!item && !error && <LoadingIndicator compact />}
        {error && <p className="error">{error}</p>}
        {item && (
          <>
            <div className="fba-side">
              <div>
                <label htmlFor="fba-status">{t("feedback.columns.status")}</label>
                <select id="fba-status" value={item.status} disabled={busy} onChange={(e) => void run(() => feedbackAdminApi.update(item.id, { status: e.target.value as FeedbackStatus }))} data-testid="feedback-status">
                  {FEEDBACK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {t(`feedback.status.${s}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="fba-category">{t("feedback.filters.category")}</label>
                <select id="fba-category" value={item.category} disabled={busy} onChange={(e) => void run(() => feedbackAdminApi.update(item.id, { category: e.target.value as FeedbackCategory }))}>
                  {FEEDBACK_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {t(`feedback.category.${c}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ gridColumn: "1 / -1" }}>
                <label htmlFor="fba-github">{t("feedback.github")}</label>
                <div className="fba-github">
                  <input id="fba-github" type="url" value={github} placeholder={t("feedback.githubPlaceholder")} onChange={(e) => setGithub(e.target.value)} />
                  {github !== (item.githubUrl ?? "") ? (
                    <button type="button" className="small" disabled={busy} onClick={() => void run(() => feedbackAdminApi.update(item.id, { githubUrl: github.trim() || null }))}>
                      {t("feedback.save")}
                    </button>
                  ) : (
                    item.githubUrl && (
                      <a className="btn small" href={item.githubUrl} target="_blank" rel="noreferrer">
                        <Icon name="link" /> {t("feedback.openLink")}
                      </a>
                    )
                  )}
                </div>
              </div>
            </div>
            <div className="fba-person">
              <span className="account-avatar">{initials(item.userName)}</span>
              <div>
                <strong>{item.userName ?? t("feedback.unknownUser")}</strong>
                <span>{[item.userEmail, item.companyName].filter(Boolean).join(" · ")}</span>
              </div>
            </div>
            <div className="fb-detail-head">
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <span className={`fba-kind ${item.kind}`}>{t(`feedback.kind.${item.kind}`)}</span>
                <span className="badge">{t(`feedback.category.${item.category}`)}</span>
                <StatusBadge status={item.status} />
              </div>
              {item.title && <h3>{item.title}</h3>}
            </div>
            <p className="fb-detail-msg">{item.message}</p>
            {item.attachmentList.length > 0 && (
              <div className="fb-thumbs" data-testid="feedback-detail-images">
                {item.attachmentList.map((a) => (
                  <figure key={a.id} className="fb-thumb" title={`${a.name} · ${formatSize(a.size)}`}>
                    <a href={a.url} target="_blank" rel="noreferrer">
                      <img src={a.url} alt={a.name} loading="lazy" />
                    </a>
                    {a.screenshot && <span className="fb-thumb-tag">{t("feedback.screenshot")}</span>}
                  </figure>
                ))}
              </div>
            )}
            <details className="fb-context" style={{ marginTop: 12 }}>
              <summary>
                <Icon name="info" />
                {t("feedback.context.title")}
              </summary>
              <dl>
                {contextRows.map(([k, v]) => (
                  <div key={k} style={{ display: "contents" }}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </details>
            <div className="fba-note">
              <label htmlFor="fba-note">{t("feedback.note")}</label>
              <textarea
                id="fba-note"
                maxLength={FEEDBACK_MAX_NOTE}
                value={note}
                placeholder={t("feedback.notePlaceholder")}
                onChange={(e) => setNote(e.target.value)}
                data-testid="feedback-note"
              />
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span className="muted small">{t("feedback.noteHint")}</span>
                <button
                  type="button"
                  className="primary"
                  disabled={busy || note.trim() === (item.internalNote ?? "")}
                  onClick={() => void run(() => feedbackAdminApi.update(item.id, { internalNote: note.trim() || null }))}
                  data-testid="feedback-note-save"
                >
                  {t("feedback.saveNote")}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </aside>,
    document.body,
  );
}

function UsageCard() {
  const { t } = useTranslation("admin");
  const [days, setDays] = useState(30);
  const { data: usage } = useLoad(() => get<UsageReportDto>(`/admin/usage?days=${days}`), [days]);
  return (
    <div className="card stack">
      <div className="row">
        <h2 style={{ margin: 0 }}>{t("usage.title")}</h2>
        <div className="spacer" />
        <select value={days} style={{ width: "auto" }} aria-label={t("usage.period")} onChange={(e) => setDays(Number(e.target.value))}>
          {[7, 30, 90].map((d) => (
            <option key={d} value={d}>
              {t("usage.days", { count: d })}
            </option>
          ))}
        </select>
      </div>
      {usage && !usage.on && <p className="notice small">{t("usage.off")}</p>}
      {usage && usage.pages.length === 0 && usage.on && <p className="muted">{t("usage.empty")}</p>}
      {!!usage?.pages.length && (
        <table data-testid="usage-list">
          <thead>
            <tr>
              <th>{t("usage.columns.page")}</th>
              <th style={{ textAlign: "right" }}>{t("usage.columns.views")}</th>
              <th style={{ textAlign: "right" }}>{t("usage.columns.exits")}</th>
              <th style={{ textAlign: "right" }}>{t("usage.columns.exitRate")}</th>
            </tr>
          </thead>
          <tbody>
            {usage.pages.map((p) => (
              <tr key={p.page}>
                <td className="mono small">{p.page}</td>
                <td style={{ textAlign: "right" }}>{formatNumber(p.views)}</td>
                <td style={{ textAlign: "right" }}>{formatNumber(p.exits)}</td>
                <td style={{ textAlign: "right" }}>{p.views ? formatPercent(p.exits / p.views) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small" style={{ margin: 0 }}>
        {t("usage.note")}
      </p>
    </div>
  );
}
