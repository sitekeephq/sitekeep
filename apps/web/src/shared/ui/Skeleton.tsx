import { useTranslation } from "react-i18next";

/**
 * Placeholders shown while the app or a page loads (#206 "Load time"), instead of a blank screen
 * with "SiteKeep yükleniyor…". The same shapes are in index.html (before any script runs), so the
 * page does not jump when React takes over.
 */

/** A page's content placeholder: a title, a toolbar and a few rows. */
export function PageSkeleton() {
  const { t } = useTranslation("shell");
  return (
    <div className="page sk-page" role="status" aria-busy="true" aria-label={t("app.loading")}>
      <div className="sk sk-title" />
      <div className="sk sk-bar" />
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="sk sk-row" />
      ))}
    </div>
  );
}

/** The whole app while the session is checked: the top bar and a page placeholder. */
export function AppSkeleton() {
  return (
    <div className="app">
      <div className="topbar sk-topbar" aria-hidden="true">
        <span className="sk sk-brand" />
      </div>
      <main className="main">
        <PageSkeleton />
      </main>
    </div>
  );
}
