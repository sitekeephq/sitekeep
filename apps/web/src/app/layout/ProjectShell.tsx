import { useCallback, useEffect, useState } from "react";
import { askShortcutLabel, searchShortcutLabel } from "../../shared/lib/shortcut";
import { MENU_INTEGRATIONS, type ProjectDto } from "@sitekeep/shared";
import { NavLink, Outlet, useLocation, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { webCapability } from "../../sdk/capabilities";

import { isModelAskVisible, MODEL_ASK_VISIBILITY_EVENT } from "../../shared/ai/panel-coordination";
import { api, formatDate } from "../../shared/api/api";
import { request } from "../../shared/api/client";
import { Icon } from "../../shared/ui/Icon";
import { LoadingIndicator } from "../../shared/ui/LoadingIndicator";
import { ProjectContext } from "../context/project";
import { useAuth } from "../context/auth";
import { projectNav, projectNavItems } from "../navigation";
import { SearchPalette } from "./SearchPalette";
import { ProductTour } from "../../features/onboarding/ProductTour";
import { PageTourButton } from "../../features/onboarding/PageTour";
import { TOUR_MENU_EVENT } from "../../features/onboarding/tour";
import { HelpButton } from "./HelpPanel";

const PROJECT_NAV_COLLAPSED_KEY = "cde.projectNav.collapsed";

export function ProjectShell() {
  // "Projeye Sor" is the AI module's; without it there is no Sor button.
  const AskPanel = webCapability("ai.ui")?.AskPanel;
  const { t } = useTranslation("shell");
  const { pid } = useParams();
  const location = useLocation();
  const { user } = useAuth();
  const [project, setProject] = useState<ProjectDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  // "Sor" panel: mounted on first open, then only hidden so the conversation is kept.
  const [askOpen, setAskOpen] = useState(false);
  const [askMounted, setAskMounted] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [modelAskOpen, setModelAskOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try {
      return localStorage.getItem(PROJECT_NAV_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const openAsk = useCallback(() => {
    if (modelAskOpen) return;
    setMenuOpen(false);
    setAskMounted(true);
    setAskOpen(true);
  }, [modelAskOpen]);
  const closeAsk = useCallback(() => setAskOpen(false), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase();
        // Ctrl+K is the project search; the AI question panel moved to Ctrl+J.
        if (key === "k") {
          e.preventDefault();
          setSearchOpen((o) => !o);
        } else if (key === "j" && AskPanel) {
          e.preventDefault();
          if (modelAskOpen) return;
          setSearchOpen(false);
          setAskMounted(true);
          setAskOpen((o) => !o);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modelAskOpen, AskPanel]);

  useEffect(() => {
    const onVisibility = (event: Event) => {
      const open = (event as CustomEvent<boolean>).detail;
      setModelAskOpen(open);
      if (open) setAskOpen(false);
    };
    window.addEventListener(MODEL_ASK_VISIBILITY_EVENT, onVisibility);
    setModelAskOpen(isModelAskVisible());
    return () => window.removeEventListener(MODEL_ASK_VISIBILITY_EVENT, onVisibility);
  }, []);

  useEffect(() => {
    setAskOpen(false);
    setAskMounted(false);
    setSearchOpen(false);
    setModelAskOpen(false);
    setMenuOpen(false);
  }, [pid]);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const onTourMenu = (event: Event) => setMenuOpen(!!(event as CustomEvent<boolean>).detail);
    window.addEventListener(TOUR_MENU_EVENT, onTourMenu);
    return () => window.removeEventListener(TOUR_MENU_EVENT, onTourMenu);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.body.classList.add("nav-drawer-open");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("nav-drawer-open");
    };
  }, [menuOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(PROJECT_NAV_COLLAPSED_KEY, navCollapsed ? "1" : "0");
    } catch {
      // The navigation still works when browser storage is unavailable.
    }
  }, [navCollapsed]);

  useEffect(() => {
    setProject(null);
    setError(null);
    api.project(pid!).then(setProject, (e: Error) => setError(e.message));
  }, [pid]);

  useEffect(() => {
    const onChange = () => void api.project(pid!).then(setProject, () => undefined);
    window.addEventListener("cde:project-changed", onChange);
    return () => window.removeEventListener("cde:project-changed", onChange);
  }, [pid]);

  // Integration menus (Forma Eşitleme) only where the integration is set up, unless the project shows them (#207).
  const [integrationsInUse, setIntegrationsInUse] = useState<Record<string, boolean>>({});
  const formaCheck = !!project?.isProjectAdmin && !!webCapability("connect.ui") && !project?.menu?.shown.includes("forma-esitleme");
  useEffect(() => {
    if (!formaCheck || !pid) return;
    let alive = true;
    request<{ connections?: unknown[] }>("GET", `/projects/${pid}/integrations/autodesk`).then(
      (r) => alive && setIntegrationsInUse((m) => ({ ...m, "forma-esitleme": !!r.connections?.length })),
      // Unknown state: keep the entry rather than hide a working integration.
      () => alive && setIntegrationsInUse((m) => ({ ...m, "forma-esitleme": true })),
    );
    return () => {
      alive = false;
    };
  }, [formaCheck, pid]);

  if (error) return <div className="page error">{error}</div>;
  if (!project) return <LoadingIndicator className="page" />;

  const hiddenEntries = new Set(project.menu?.hidden ?? []);
  const menuVisible = (to: string) =>
    !hiddenEntries.has(to) && (!MENU_INTEGRATIONS.includes(to) || !!project.menu?.shown.includes(to) || integrationsInUse[to] !== false);

  const section = location.pathname.split("/")[3] ?? "";
  const current = projectNavItems().find((i) => i.to === section || (section === "view" && i.to === "files"));

  return (
    <ProjectContext.Provider value={project}>
      <div className={`project-layout${navCollapsed ? " nav-collapsed" : ""}`}>
        <aside className={`sidenav${menuOpen ? " menu-open" : ""}`} aria-label={t("projectShell.navLabel")} data-collapsed={navCollapsed || undefined}>
          <div className="sidenav-bar">
            <button
              type="button"
              className="sidenav-menu-btn"
              aria-label={menuOpen ? t("projectShell.closeMenu") : t("projectShell.openMenu")}
              aria-expanded={menuOpen}
              aria-controls="project-nav-drawer"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span className="sidenav-menu-icon" aria-hidden="true" />
            </button>
            <span className="sidenav-code">{project.code}</span>
            <strong className="sidenav-current">{current ? t(current.labelKey) : project.name}</strong>
            <PageTourButton section={section} compact />
            <button type="button" className="sidenav-ask sidenav-ask-bar" aria-label={t("search.title")} onClick={() => setSearchOpen(true)}>
              <Icon name="search" />
              <span>{t("search.open")}</span>
            </button>
            {AskPanel && (
              <button
                type="button"
                className="sidenav-ask sidenav-ask-bar"
                aria-label={t("projectShell.ask")}
                onClick={openAsk}
                disabled={modelAskOpen}
                title={modelAskOpen ? t("projectShell.askBlocked") : t("projectShell.askTitle", { shortcut: askShortcutLabel() })}
              >
                <Icon name="spark" />
                <span>{t("projectShell.ask")}</span>
              </button>
            )}
          </div>
          {menuOpen && (
            <button type="button" className="sidenav-backdrop" aria-label={t("projectShell.dismissMenu")} onClick={() => setMenuOpen(false)} />
          )}
          <div className="sidenav-drawer" id="project-nav-drawer">
            <div className="sidenav-project">
              <span className="sidenav-code">{project.code}</span>
              <div className="sidenav-project-copy">
                <strong title={project.name}>{project.name}</strong>
                <span>{project.isProjectAdmin ? t("projectShell.projectAdmin") : t("projectShell.projectMember")}</span>
              </div>
            </div>
            <nav className="sidenav-scroll">
              {projectNav().map((group) => {
                const items = group.items.filter((i) => {
                  if (i.systemAdmin && !user?.isAdmin) return false;
                  if (!menuVisible(i.to)) return false;
                  return !i.adminOnly || project.isProjectAdmin;
                });
                if (!items.length) return null;
                return (
                  <div className="sidenav-group" key={group.titleKey}>
                    <div className="sidenav-title">{t(group.titleKey)}</div>
                    {items.map((item) => (
                      <NavLink
                        key={item.to}
                        to={item.to}
                        className="sidenav-link"
                        title={navCollapsed ? t(item.labelKey) : undefined}
                        aria-label={navCollapsed ? t(item.labelKey) : undefined}
                        data-tour={`nav-${item.to}`}
                      >
                        <Icon name={item.icon} />
                        <span>{t(item.labelKey)}</span>
                      </NavLink>
                    ))}
                  </div>
                );
              })}
            </nav>
            <button className="sidenav-ask" onClick={() => setSearchOpen(true)} title={t("search.title")} aria-label={t("search.title")}>
              <Icon name="search" />
              <span>{t("search.open")}</span>
              <kbd>{searchShortcutLabel()}</kbd>
            </button>
            {AskPanel && (
              <button
                className="sidenav-ask"
                aria-label={t("projectShell.ask")}
                onClick={openAsk}
                disabled={modelAskOpen}
                title={modelAskOpen ? t("projectShell.askBlocked") : t("projectShell.askTitle", { shortcut: askShortcutLabel() })}
              >
                <Icon name="spark" />
                <span>{t("projectShell.ask")}</span>
                <kbd>{askShortcutLabel()}</kbd>
              </button>
            )}
            <button
              className="sidenav-collapse"
              onClick={() => setNavCollapsed((value) => !value)}
              title={navCollapsed ? t("projectShell.expand") : t("projectShell.collapse")}
              aria-label={navCollapsed ? t("projectShell.expand") : t("projectShell.collapse")}
              aria-expanded={!navCollapsed}
            >
              <span aria-hidden="true">{navCollapsed ? "›" : "‹"}</span>
              <span className="sidenav-collapse-label">{navCollapsed ? t("projectShell.expandShort") : t("projectShell.collapse")}</span>
            </button>
          </div>
        </aside>
        <div className="project-content">
          <div className="breadcrumbs" aria-label={t("projectShell.breadcrumbs")}>
            <NavLink to="/home">{t("projectShell.projects")}</NavLink>
            <span className="sep">/</span>
            <NavLink to={`/projects/${project.id}/files`}>{project.code}</NavLink>
            {current && (
              <>
                <span className="sep">/</span>
                <span aria-current="page">{t(current.labelKey)}</span>
              </>
            )}
            <span className="spacer" />
            <HelpButton />
            <PageTourButton section={section} />
          </div>
          {project.closedAt && (
            <div className="notice small" role="status" data-testid="project-closed-banner" style={{ margin: "0 0 8px" }}>
              {t("projectShell.closed", { date: formatDate(project.closedAt) })}
            </div>
          )}
          <div className="project-outlet">
            {current && hiddenEntries.has(current.to) && !project.isProjectAdmin ? (
              <div className="page notice" role="status" data-testid="menu-hidden">
                {t("projectShell.menuHidden")}
              </div>
            ) : (
              <>
                {current && project.menu?.readOnly.includes(current.to) && (
                  <div className="notice small" role="status" data-testid="menu-read-only" style={{ margin: "0 0 8px" }}>
                    {t("projectShell.menuReadOnly")}
                  </div>
                )}
                <Outlet />
              </>
            )}
          </div>
        </div>
      </div>
      {searchOpen && <SearchPalette projectId={project.id} onClose={() => setSearchOpen(false)} />}
      {AskPanel && askMounted && <AskPanel projectId={project.id} open={askOpen} onClose={closeAsk} />}
      <ProductTour />
    </ProjectContext.Provider>
  );
}
