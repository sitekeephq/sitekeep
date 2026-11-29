import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { NotificationDto, NotificationProjectCount } from "@sitekeep/shared";
import { api, formatDate } from "../../shared/api/api";
import { LoadingIndicator } from "../../shared/ui/LoadingIndicator";

const POLL_MS = 30_000;

/** The project a notification belongs to (code, name on hover); nothing for notifications without one. */
export function NotificationProjectBadge({ n }: { n: Pick<NotificationDto, "projectId" | "projectCode" | "projectName"> }) {
  const { t } = useTranslation("shell");
  if (!n.projectId) return null;
  return (
    <span className="badge info mono notification-project" title={n.projectName ?? undefined} data-testid="notification-project">
      {n.projectCode ?? t("notifications.otherProject")}
    </span>
  );
}

/**
 * Top-bar bell: unread count, polled; the dropdown lists recent notifications (unread first) with
 * their project, and the projects with unread notifications (each opens the filtered list).
 */
export function NotificationBell() {
  const { t } = useTranslation("shell");
  const navigate = useNavigate();
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationDto[] | null>(null);
  const [byProject, setByProject] = useState<NotificationProjectCount[]>([]);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    const tick = () =>
      api.notificationCount().then(
        (r) => alive && setUnread(r.unread),
        () => undefined,
      );
    void tick();
    const t = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    api.notifications({ limit: 20 }).then(setItems, () => setItems([]));
    api.notificationCountByProject().then(
      (r) => {
        setUnread(r.unread);
        setByProject(r.byProject);
      },
      () => undefined,
    );
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  async function openItem(n: NotificationDto) {
    if (!n.readAt) {
      await api.readNotification(n.id).catch(() => undefined);
      setUnread((u) => Math.max(0, u - 1));
    }
    setOpen(false);
    if (n.link) navigate(n.link);
  }

  async function readAll() {
    await api.readAllNotifications().catch(() => undefined);
    setUnread(0);
    setByProject([]);
    setItems((list) => list?.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })) ?? null);
  }

  return (
    <div className="bell" ref={box}>
      <button className="topbar-icon" aria-label={t("notifications.unreadLabel", { count: unread })} title={t("notifications.title")} onClick={() => setOpen((o) => !o)}>
        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />
        </svg>
        {unread > 0 && <span className="bell-count">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="bell-menu">
          <div className="row" style={{ padding: "8px 12px", borderBottom: "1px solid var(--border)" }}>
            <strong>{t("notifications.title")}</strong>
            <div className="spacer" />
            {unread > 0 && (
              <button className="small" onClick={() => void readAll()}>
                {t("notifications.actions.readAll")}
              </button>
            )}
          </div>
          {byProject.length > 1 && (
            <div className="bell-projects" data-testid="bell-projects">
              {byProject.map((c) => (
                <Link
                  key={c.projectId ?? "none"}
                  to={`/notifications?state=unread&project=${c.projectId ?? "none"}`}
                  onClick={() => setOpen(false)}
                  title={c.projectName ?? undefined}
                >
                  <span className="badge mono">
                    {c.projectCode ?? t("notifications.filter.noProject")} · {c.unread}
                  </span>
                </Link>
              ))}
            </div>
          )}
          {items === null && <LoadingIndicator compact />}
          {items?.length === 0 && <div className="muted small" style={{ padding: 12 }}>{t("notifications.empty")}</div>}
          {items?.map((n) => (
            <div
              key={n.id}
              className={`bell-item${n.readAt ? "" : " unread"}`}
              onClick={() => void openItem(n)}
              role="button"
              tabIndex={0}
            >
              <div className="row wrap" style={{ gap: 6 }}>
                <NotificationProjectBadge n={n} />
                <span className="small muted">{formatDate(n.createdAt)}</span>
              </div>
              <div className="small">{n.title}</div>
              {n.body && <div className="small muted">{n.body}</div>}
            </div>
          ))}
          <div className="row" style={{ padding: "8px 12px" }}>
            <Link to="/notifications" onClick={() => setOpen(false)}>
              {t("notifications.actions.seeAll")}
            </Link>
            <div className="spacer" />
            <Link to="/notifications?settings=1" onClick={() => setOpen(false)}>
              {t("notifications.actions.settings")}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
