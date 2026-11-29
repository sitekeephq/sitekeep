import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { EMAIL_NOTIFY_TYPES, type NotificationDto, type NotificationProjectCount } from "@sitekeep/shared";
import { api, formatDate, type NotificationQuery } from "../../shared/api/api";
import { LoadingIndicator } from "../../shared/ui/LoadingIndicator";
import { EmailNotificationsCard } from "../../features/auth/components/EmailNotificationsCard";
import { webModules } from "../modules";
import { NotificationProjectBadge } from "./NotificationBell";

const PAGE = 30;
const TYPES = [...EMAIL_NOTIFY_TYPES, "other"] as const;

/**
 * "Tüm bildirimler": every notification of the signed-in user, with its project; filters (project,
 * read state, type) in the address, paging, "mark all read" within the filter and the e-mail
 * preferences of the account (EmailNotificationsCard) one click away.
 */
export function NotificationsPage() {
  const { t } = useTranslation(["shell", "auth"]);
  const [params, setParams] = useSearchParams();
  const filter: NotificationQuery = {
    project: params.get("project") ?? undefined,
    state: (params.get("state") as NotificationQuery["state"]) ?? undefined,
    type: params.get("type") ?? undefined,
  };
  const filtered = !!(filter.project || filter.state || filter.type);
  const key = `${filter.project ?? ""}|${filter.state ?? ""}|${filter.type ?? ""}`;
  const [items, setItems] = useState<NotificationDto[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [counts, setCounts] = useState<NotificationProjectCount[]>([]);
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([]);
  const settingsOpen = params.get("settings") === "1";

  const loadCounts = useCallback(() => {
    api.notificationCountByProject().then(
      (r) => setCounts(r.byProject),
      () => undefined,
    );
  }, []);

  const load = useCallback(
    async (offset: number) => {
      setBusy(true);
      try {
        const page = await api.notifications({ ...filter, limit: PAGE + 1, offset });
        setMore(page.length > PAGE);
        setItems((prev) => [...(offset ? (prev ?? []) : []), ...page.slice(0, PAGE)]);
      } catch {
        if (!offset) setItems([]);
        setMore(false);
      } finally {
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );

  useEffect(() => {
    setItems(null);
    void load(0);
  }, [load]);

  useEffect(() => {
    loadCounts();
    api.projects().then(
      (list) => setProjects(list.map((p) => ({ id: p.id, code: p.code, name: p.name }))),
      () => undefined,
    );
  }, [loadCounts]);

  function setParam(name: string, value: string | undefined) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  }

  function markRead(n: NotificationDto) {
    if (n.readAt) return;
    void api.readNotification(n.id).then(loadCounts, () => undefined);
    setItems((list) => list?.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)) ?? null);
  }

  async function readAll() {
    await api.readAllNotifications({ project: filter.project, type: filter.type }).catch(() => undefined);
    loadCounts();
    if (filter.state === "unread") void load(0);
    else setItems((list) => list?.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })) ?? null);
  }

  // Projects with unread notifications first (with their count), then the rest of the user's projects.
  const unreadOf = (id: string | null) => counts.find((c) => c.projectId === id)?.unread ?? 0;
  const projectOptions = [
    ...counts.filter((c) => c.projectId).map((c) => ({ id: c.projectId!, code: c.projectCode ?? "?", name: c.projectName ?? "" })),
    ...projects.filter((p) => !counts.some((c) => c.projectId === p.id)),
  ];
  const anyUnread = filter.project ? unreadOf(filter.project === "none" ? null : filter.project) > 0 : counts.length > 0;
  const types = TYPES.filter((type) => type !== "delegation" || webModules.some((m) => m.id === "platform"));

  return (
    <div className="page notifications-page" style={{ maxWidth: 900 }}>
      <div className="row wrap">
        <h1 style={{ margin: 0 }}>{t("notifications.allTitle")}</h1>
        <div className="spacer" />
        {anyUnread && (
          <button onClick={() => void readAll()} data-testid="notifications-read-all">
            {t(filtered ? "notifications.actions.readAllFiltered" : "notifications.actions.readAll")}
          </button>
        )}
        <button
          className={settingsOpen ? "active" : undefined}
          aria-expanded={settingsOpen}
          onClick={() => setParam("settings", settingsOpen ? undefined : "1")}
          data-testid="notifications-settings"
        >
          {t("notifications.actions.settings")}
        </button>
      </div>

      {settingsOpen && (
        <div style={{ marginTop: 12 }}>
          <EmailNotificationsCard />
          <p className="small muted">
            {t("notifications.settingsHint")} <Link to="/account">{t("notifications.accountLink")}</Link>
          </p>
        </div>
      )}

      <div className="row wrap notifications-filters" style={{ marginTop: 12 }}>
        <label>
          <span className="small muted">{t("notifications.filter.project")}</span>
          <select value={filter.project ?? ""} onChange={(e) => setParam("project", e.target.value || undefined)} data-testid="notifications-filter-project">
            <option value="">{t("notifications.filter.allProjects")}</option>
            {projectOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} {p.name}
                {unreadOf(p.id) ? ` (${unreadOf(p.id)})` : ""}
              </option>
            ))}
            <option value="none">
              {t("notifications.filter.noProject")}
              {unreadOf(null) ? ` (${unreadOf(null)})` : ""}
            </option>
          </select>
        </label>
        <label>
          <span className="small muted">{t("notifications.filter.state")}</span>
          <select value={filter.state ?? ""} onChange={(e) => setParam("state", e.target.value || undefined)} data-testid="notifications-filter-state">
            <option value="">{t("notifications.filter.allStates")}</option>
            <option value="unread">{t("notifications.filter.unread")}</option>
            <option value="read">{t("notifications.filter.read")}</option>
          </select>
        </label>
        <label>
          <span className="small muted">{t("notifications.filter.type")}</span>
          <select value={filter.type ?? ""} onChange={(e) => setParam("type", e.target.value || undefined)} data-testid="notifications-filter-type">
            <option value="">{t("notifications.filter.allTypes")}</option>
            {types.map((type) => (
              <option key={type} value={type}>
                {type === "other" ? t("notifications.filter.otherType") : t(`auth:account.emailNotifications.types.${type}.label`)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {items === null && <LoadingIndicator />}

      {items?.length === 0 && (
        <div className="card empty-cell" data-testid="notifications-empty" style={{ marginTop: 12 }}>
          <strong>{t(filtered ? "notifications.emptyFiltered" : "notifications.empty")}</strong>
          <span>{t(filtered ? "notifications.emptyFilteredHint" : "notifications.emptyHint")}</span>
          <div className="row wrap" style={{ justifyContent: "center", marginTop: 8 }}>
            {filtered ? (
              <button onClick={() => setParams(settingsOpen ? { settings: "1" } : {}, { replace: true })}>{t("notifications.actions.clearFilters")}</button>
            ) : (
              <Link to="/tasks">{t("notifications.actions.myTasks")}</Link>
            )}
          </div>
        </div>
      )}

      {!!items?.length && (
        <div className="card notifications-list" style={{ padding: 0, marginTop: 12 }} data-testid="notifications-list">
          {items.map((n) => {
            const content = (
              <>
                <div className="row wrap" style={{ gap: 6 }}>
                  <NotificationProjectBadge n={n} />
                  <span className="small muted">{formatDate(n.createdAt)}</span>
                  {!n.readAt && <span className="visually-hidden">{t("notifications.filter.unread")}</span>}
                </div>
                <div className="notification-title">{n.title}</div>
                {n.body && <div className="small muted">{n.body}</div>}
              </>
            );
            return n.link ? (
              <Link key={n.id} to={n.link} className={`bell-item${n.readAt ? "" : " unread"}`} onClick={() => markRead(n)} data-testid="notification-item">
                {content}
              </Link>
            ) : (
              <div
                key={n.id}
                className={`bell-item${n.readAt ? "" : " unread"}`}
                role="button"
                tabIndex={0}
                onClick={() => markRead(n)}
                onKeyDown={(e) => e.key === "Enter" && markRead(n)}
                data-testid="notification-item"
              >
                {content}
              </div>
            );
          })}
        </div>
      )}

      {more && (
        <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
          <button disabled={busy} onClick={() => void load(items?.length ?? 0)} data-testid="notifications-more">
            {t("notifications.actions.more")}
          </button>
        </div>
      )}
    </div>
  );
}
