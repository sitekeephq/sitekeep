import { useEffect, useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PRIVACY_CHANGED_EVENT, privacyApi } from "../../shared/api/api-privacy";
import { useAuth } from "../context/auth";
import { prefetchCommonPages } from "../routes/pages";
import { TopBar } from "./TopBar";
import { ShortcutsHost } from "./Shortcuts";
import { HelpHost } from "./HelpPanel";
import { FeedbackHost } from "./Feedback";
import { countView, startUsage } from "../../shared/lib/usage";

export function Shell() {
  const { user } = useAuth();
  // After the first paint, the most used pages are fetched in the background (#206).
  useEffect(() => prefetchCommonPages(), []);
  // Usage count (#207 §11): only page patterns, only when Gizlilik Merkezi turned it on.
  const location = useLocation();
  useEffect(() => void startUsage(), []);
  useEffect(() => countView(location.pathname), [location.pathname]);

  return (
    <div className="app">
      <TopBar />
      {user?.isAdmin && <KillSwitchBanner />}
      <main className="main">
        <Outlet />
      </main>
      <ShortcutsHost />
      <HelpHost />
      <FeedbackHost />
    </div>
  );
}

function KillSwitchBanner() {
  const { t } = useTranslation("shell");
  const [on, setOn] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      void privacyApi.status().then(
        (status) => alive && setOn(status.killSwitch),
        () => undefined,
      );
    load();
    window.addEventListener(PRIVACY_CHANGED_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(PRIVACY_CHANGED_EVENT, load);
    };
  }, []);

  if (!on) return null;

  return (
    <div className="privacy-banner" role="status">
      {t("privacyBanner.message")} <Link to="/administration?tab=privacy">{t("privacyBanner.link")}</Link>
    </div>
  );
}
