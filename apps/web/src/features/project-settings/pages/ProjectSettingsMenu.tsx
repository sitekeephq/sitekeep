import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  MENU_ALWAYS,
  MENU_INTEGRATIONS,
  MENU_OTHERS,
  type MenuLevel,
  type ProjectMenuSettings,
  type ProjectRoleDto,
} from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { hubApi } from "../../../shared/api/api-hub";
import { useProject } from "../../../app/context/project";
import { projectNavItems } from "../../../app/navigation";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";

type Menu = Required<ProjectMenuSettings>;

/**
 * Proje Ayarları → Modüller → Menü ve İzinler (#207 P2): every entry of the project menu (core and modules)
 * with "in the menu" and, per project role and for other members, a level (Düzenleyebilir / Görüntüleyebilir /
 * Erişemez) that the server enforces on the entry's API. Project administrators are never restricted.
 * Integration entries (Forma Eşitleme) appear only where the integration is set up, unless shown here.
 */
export function MenuAccessSettings() {
  const { t } = useTranslation(["projectSettings", "shell", "common"]);
  const project = useProject();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [roles, setRoles] = useState<ProjectRoleDto[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    hubApi.menuAccess(project.id).then(
      (m) => {
        if (!alive) return;
        setMenu(m);
        setSaved(JSON.stringify(m));
      },
      (e: Error) => alive && setMsg({ ok: false, text: e.message }),
    );
    api.roles(project.id).then(
      (r) => alive && setRoles(r),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [project.id]);

  const entries = useMemo(() => projectNavItems().filter((i) => !["deleted", "settings", "sistem-durumu"].includes(i.to)), []);
  const columns = [...roles.map((r) => ({ id: r.id, name: r.name })), { id: MENU_OTHERS, name: t("menuAccess.others") }];

  if (!menu) return msg ? <p className="error">{msg.text}</p> : <LoadingIndicator compact />;

  const dirty = JSON.stringify(menu) !== saved;
  const level = (entry: string, role: string): MenuLevel => menu.access[entry]?.[role] ?? "edit";
  const setLevel = (entry: string, role: string, value: MenuLevel) =>
    setMenu((m) => {
      const rules = { ...(m!.access[entry] ?? {}) };
      if (value === "edit") delete rules[role];
      else rules[role] = value;
      const access = { ...m!.access };
      if (Object.keys(rules).length) access[entry] = rules;
      else delete access[entry];
      return { ...m!, access };
    });
  const toggle = (list: "hidden" | "shown", entry: string, on: boolean) =>
    setMenu((m) => ({ ...m!, [list]: on ? [...new Set([...m![list], entry])] : m![list].filter((x) => x !== entry) }));

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const next = await hubApi.setMenuAccess(project.id, menu!);
      setMenu(next);
      setSaved(JSON.stringify(next));
      window.dispatchEvent(new Event("cde:project-changed"));
      setMsg({ ok: true, text: t("modules.messages.saved") });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="menu-access-heading" data-testid="menu-access">
      <div>
        <h3 id="menu-access-heading" style={{ margin: 0 }}>
          {t("menuAccess.title")}
        </h3>
        <p className="muted small" style={{ margin: "4px 0 0" }}>
          {t("menuAccess.help")}
        </p>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className="menu-access-table">
          <thead>
            <tr>
              <th scope="col">{t("menuAccess.columns.entry")}</th>
              <th scope="col" style={{ width: 90 }}>
                {t("menuAccess.columns.inMenu")}
              </th>
              {columns.map((c) => (
                <th key={c.id} scope="col" style={{ minWidth: 140 }}>
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((item) => {
              const name = t(`shell:${item.labelKey}` as never) as string;
              const always = MENU_ALWAYS.includes(item.to);
              const integration = MENU_INTEGRATIONS.includes(item.to);
              return (
                <tr key={item.to} data-testid={`menu-entry-${item.to}`}>
                  <th scope="row" style={{ fontWeight: 500 }}>
                    {name}
                    {integration && <div className="muted small">{t("menuAccess.integrationHint")}</div>}
                  </th>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={t("menuAccess.inMenuOf", { name })}
                      checked={always || !menu.hidden.includes(item.to)}
                      disabled={always || busy}
                      onChange={(e) => toggle("hidden", item.to, !e.target.checked)}
                    />
                    {integration && (
                      <label className="row small" style={{ gap: 4, marginTop: 4 }}>
                        <input
                          type="checkbox"
                          checked={menu.shown.includes(item.to)}
                          disabled={busy || menu.hidden.includes(item.to)}
                          onChange={(e) => toggle("shown", item.to, e.target.checked)}
                        />
                        {t("menuAccess.alwaysShow")}
                      </label>
                    )}
                  </td>
                  {always || integration || item.adminOnly ? (
                    <td colSpan={columns.length} className="muted small">
                      {always ? t("menuAccess.alwaysOn") : t("menuAccess.adminsOnly")}
                    </td>
                  ) : (
                    columns.map((c) => (
                      <td key={c.id}>
                        <select
                          value={level(item.to, c.id)}
                          disabled={busy || menu.hidden.includes(item.to)}
                          aria-label={t("menuAccess.levelOf", { entry: name, role: c.name })}
                          onChange={(e) => setLevel(item.to, c.id, e.target.value as MenuLevel)}
                        >
                          <option value="edit">{t("menuAccess.levels.edit")}</option>
                          <option value="view">{t("menuAccess.levels.view")}</option>
                          <option value="none">{t("menuAccess.levels.none")}</option>
                        </select>
                      </td>
                    ))
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="row wrap">
        <button className="primary" disabled={!dirty || busy} onClick={() => void save()}>
          {t("common:actions.save")}
        </button>
        {dirty && <span className="muted small">{t("menuAccess.unsaved")}</span>}
      </div>
      {msg && (
        <p className={msg.ok ? "notice small" : "error"} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      )}
    </section>
  );
}
