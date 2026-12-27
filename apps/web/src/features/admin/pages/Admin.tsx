import { useState } from "react";
import { NO_PROJECT, companyGaps, companyProjectOptions, filterCompaniesByProject } from "../company-projects";
import { CompanyEditDialog } from "./CompanyEditDialog";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  MEMBER_PICKER_SCOPES,
  companyCodeInput,
  toCsv,
  usersFinding,
  type CompanyDto,
  type GoogleAuthSettings,
  type InvitationSettings,
  type MemberPickerScope,
  type UserDto,
} from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { useAuth } from "../../../app/context/auth";
import { useLoad } from "../../../app/context/project";
import { useAsk } from "../../../shared/ui/Ask";
import { Dialog } from "../../../shared/ui/Dialog";
import { CsvImportDialog } from "../../../shared/ui/CsvImportDialog";
import { downloadCsv } from "../../../shared/lib/csv-file";
import { currentIntlLocale } from "../../../i18n";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";
import { webCapability } from "../../../sdk/capabilities";
import { AdminOfficeSection } from "./AdminOffice";
import { AdminProjectsSection } from "./AdminProjects";
import { AdminSmtpSection } from "./AdminSmtp";
import { AdminOAuthSection } from "./AdminOAuth";
import { AdminPrivacySection } from "./AdminPrivacy";
import { AdminFeedbackSection } from "./AdminFeedback";
import { AdminStatusSection } from "./AdminStatus";
import { AdminLicenseSection } from "./AdminLicense";
import { AdminSecuritySection } from "./AdminSecurity";
import { AdminSecurityLogSection, SecurityAlertCards } from "./AdminSecurityLog";
import { securityApi } from "../../../shared/api/api-security";
import { invitationsApi } from "../../../shared/api/api-invitations";
import { shareApi } from "../../../shared/api/api-share";
import { PersonalDataDialog, isAnonymisedUser } from "./AdminDataSubject";

type AdminTab = "users" | "projects" | "security" | "securityLog" | "ai" | "office" | "smtp" | "oauth" | "privacy" | "feedback" | "status" | "license" | "forma";
const ALL_ADMIN_TABS: AdminTab[] = ["users", "projects", "security", "securityLog", "ai", "office", "smtp", "oauth", "privacy", "feedback", "status", "license", "forma"];
/** What a read-only auditor sees (docs/features/SECURITY_LOG.md#auditor). */
const AUDITOR_TABS: AdminTab[] = ["securityLog", "privacy"];

export function AdminPage() {
  const { t } = useTranslation("admin");
  const { user } = useAuth();
  const isAdmin = !!user?.isAdmin;
  // ?tab=privacy opens a tab directly (the "dış bağlantılar kapalı" banner links there).
  const [params, setParams] = useSearchParams();
  const wanted = params.get("tab") as AdminTab | null;
  // "Yapay Zekâ ve MCP" is the AI module's.
  const AdminAiSection = webCapability("ai.ui")?.AdminAiSection;
  // "Forma Eşitleme" is the Connect module's.
  const AdminFormaSyncSection = webCapability("connect.ui")?.AdminFormaSyncSection;
  const ADMIN_TABS = isAdmin
    ? ALL_ADMIN_TABS.filter((k) => (k !== "ai" || !!AdminAiSection) && (k !== "forma" || !!AdminFormaSyncSection))
    : AUDITOR_TABS;
  // The tab lives in the URL (?tab=…): a reload, a link and the back button keep it.
  const tab: AdminTab = wanted && ADMIN_TABS.includes(wanted) ? wanted : ADMIN_TABS[0]!;
  const setTab = (k: AdminTab) =>
    setParams(
      (p) => {
        if (k === ADMIN_TABS[0]) p.delete("tab");
        else p.set("tab", k);
        return p;
      },
      { replace: true },
    );
  /** An alert's "Show Event": the security log filtered to the row that raised it. */
  const [focus, setFocus] = useState<number | null>(null);
  return (
    <div className="page stack">
      <h1 style={{ margin: 0 }}>{t("title")}</h1>
      <div className="row admin-tabs" style={{ gap: 6, overflowX: "auto", flexWrap: "nowrap", paddingBottom: 4 }}>
        {ADMIN_TABS.map((k) => (
          <button key={k} aria-pressed={tab === k} style={{ whiteSpace: "nowrap", flex: "0 0 auto" }} className={tab === k ? "primary" : ""} onClick={() => setTab(k)}>
            {t(`tabs.${k}`)}
          </button>
        ))}
      </div>
      {!isAdmin && <p className="notice" style={{ margin: 0 }}>{t("auditor.notice")}</p>}
      <SecurityAlertCards
        onShowEvent={(id) => {
          setFocus(id);
          setTab("securityLog");
        }}
      />
      {tab === "users" ? (
        <UsersAndCompanies />
      ) : tab === "projects" ? (
        <AdminProjectsSection />
      ) : tab === "security" ? (
        <AdminSecuritySection />
      ) : tab === "securityLog" ? (
        <AdminSecurityLogSection focus={focus} onFocusCleared={() => setFocus(null)} />
      ) : tab === "ai" && AdminAiSection ? (
        <AdminAiSection />
      ) : tab === "office" ? (
        <AdminOfficeSection />
      ) : tab === "smtp" ? (
        <AdminSmtpSection />
      ) : tab === "oauth" ? (
        <AdminOAuthSection />
      ) : tab === "privacy" ? (
        <AdminPrivacySection readOnly={!isAdmin} />
      ) : tab === "feedback" ? (
        <AdminFeedbackSection />
      ) : tab === "status" ? (
        <AdminStatusSection />
      ) : tab === "license" ? (
        <AdminLicenseSection />
      ) : AdminFormaSyncSection ? (
        <AdminFormaSyncSection />
      ) : null}
    </div>
  );
}

const USER_FILTERS = ["all", "admin", "auditor", "projectCreator", "pending", "twoFactor", "neverSignedIn"] as const;
type UserFilter = (typeof USER_FILTERS)[number];

/** Search (name, e-mail) and filters of the user list; pure, so the list and the CSV export agree. */
export function filterUsers(users: UserDto[], f: { search: string; filter: UserFilter; companyId: string }): UserDto[] {
  const q = f.search.trim().toLocaleLowerCase();
  return users.filter((u) => {
    if (q && !`${u.name} ${u.email}`.toLocaleLowerCase().includes(q)) return false;
    if (f.companyId && u.companyId !== f.companyId) return false;
    switch (f.filter) {
      case "admin": return u.isAdmin;
      case "auditor": return !!u.isAuditor;
      case "projectCreator": return !u.isAdmin && !!u.canCreateProjects;
      case "pending": return !!u.pending;
      case "twoFactor": return !!u.twoFactor;
      case "neverSignedIn": return !u.pending && !u.lastLoginAt;
      default: return true;
    }
  });
}

function UsersAndCompanies() {
  const { t } = useTranslation(["admin", "common"]);
  const { prompt, confirm } = useAsk();
  const { user: me } = useAuth();
  const { data: users, reload } = useLoad(() => api.users(), []);
  const { data: companies, reload: reloadCompanies } = useLoad(() => api.companies(), []);
  // Companies are linked to projects (docs/features/COMPANIES.md): filter the registry by project.
  const [companyProject, setCompanyProject] = useState("");
  const companyProjects = companyProjectOptions(companies ?? []);
  const shownCompanies = companies && filterCompaniesByProject(companies, companyProject);
  const [newUser, setNewUser] = useState(false);
  const [editCompany, setEditCompany] = useState<CompanyDto | null>(null);
  const gaps = companies && users ? companyGaps(companies, users) : null;
  const [csvImport, setCsvImport] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [userFilter, setUserFilter] = useState<UserFilter>("all");
  const [userCompany, setUserCompany] = useState("");
  const shownUsers = users && filterUsers(users, { search: userSearch, filter: userFilter, companyId: userCompany });
  const lastLogin = (u: UserDto) =>
    u.lastLoginAt ? new Intl.DateTimeFormat(currentIntlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(u.lastLoginAt)) : t("users.neverSignedIn");
  function exportUsers() {
    const names = new Map((companies ?? []).map((c) => [c.id, c.name]));
    downloadCsv(
      "users.csv",
      toCsv([
        [t("common:fields.email"), t("common:fields.name"), t("common:fields.company"), t("users.columns.systemAdmin"), t("users.columns.lastLogin")],
        ...(shownUsers ?? []).map((u) => [u.email, u.name, u.companyId ? (names.get(u.companyId) ?? "") : "", u.isAdmin ? "1" : "", u.lastLoginAt ?? ""]),
      ]),
    );
  }
  const [personal, setPersonal] = useState<string | null>(null);
  const [company, setCompany] = useState("");
  const [companyCode, setCompanyCode] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>) {
    setMsg(null);
    try {
      await fn();
      reload();
      reloadCompanies();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <div className="stack">
      {msg && <p className="error">{msg}</p>}
      <GoogleDomainCard onError={setMsg} />
      <InvitationSettingsCard onError={setMsg} />
      <SharingSettingsCard onError={setMsg} />
      <div className="card">
        <div className="row" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>{t("users.title")}</h2>
          <div className="spacer" />
          <button onClick={exportUsers}>{t("users.actions.exportCsv")}</button>
          <button onClick={() => setCsvImport(true)}>{t("users.actions.importCsv")}</button>
          <button className="primary" onClick={() => setNewUser(true)}>
            {t("users.actions.add")}
          </button>
        </div>
        <div className="row wrap" style={{ marginBottom: 8 }}>
          <input
            type="search"
            style={{ flex: 1, minWidth: 200 }}
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder={t("users.search")}
            aria-label={t("users.search")}
          />
          <select value={userFilter} onChange={(e) => setUserFilter(e.target.value as UserFilter)} aria-label={t("users.filter.label")}>
            {USER_FILTERS.map((f) => (
              <option key={f} value={f}>
                {t(`users.filter.${f}`)}
              </option>
            ))}
          </select>
          <select value={userCompany} onChange={(e) => setUserCompany(e.target.value)} aria-label={t("users.filter.company")}>
            <option value="">{t("users.filter.company")}</option>
            {companies?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <table className="phone-cards">
          <thead>
            <tr>
              <th>{t("common:fields.name")}</th>
              <th>{t("common:fields.email")}</th>
              <th>{t("common:fields.company")}</th>
              <th style={{ width: 130 }}>{t("users.columns.systemAdmin")}</th>
              <th style={{ width: 150 }}>{t("users.columns.lastLogin")}</th>
              <th style={{ width: 230 }} />
            </tr>
          </thead>
          <tbody>
            {shownUsers?.map((u) => (
              <tr key={u.id}>
                <td className="pc-title">
                  {u.name}
                  {u.pending && (
                    <span className="badge warn" style={{ marginLeft: 6 }}>
                      {t("users.pending")}
                    </span>
                  )}
                  {isAnonymisedUser(u) && (
                    <span className="badge" style={{ marginLeft: 6 }}>
                      {t("users.anonymised")}
                    </span>
                  )}
                </td>
                <td className="muted">{u.email}</td>
                <td data-label={t("common:fields.company")}>
                  <select
                    style={{ minWidth: 220 }}
                    value={u.companyId ?? ""}
                    aria-label={t("users.companyOf", { name: u.name })}
                    onChange={(e) => {
                      const next = e.target.value || null;
                      const nextName = companies?.find((c) => c.id === next)?.name ?? t("common:dash");
                      // A firm change moves what the person sees in every project: ask first (the select snaps back until confirmed).
                      void confirm({
                        title: t("users.companyChange.title"),
                        message: t("users.companyChange.message", { name: u.name, company: nextName }),
                        confirmLabel: t("common:actions.save"),
                      }).then((ok) => {
                        if (ok) void act(() => api.updateUser(u.id, { companyId: next }));
                      });
                    }}
                  >
                    <option value="">{t("common:dash")}</option>
                    {companies?.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="pc-inline" data-label={t("users.columns.systemAdmin")}>
                  {u.isAdmin ? (
                    <span className="badge info">{t("common:actions.yes")}</span>
                  ) : (
                    !u.isAuditor && !u.canCreateProjects && <span className="muted">{t("common:dash")}</span>
                  )}
                  {u.isAuditor && (
                    <span className="badge" style={{ marginLeft: u.isAdmin ? 6 : 0 }} title={t("users.auditorHelp")}>
                      {t("users.auditorBadge")}
                    </span>
                  )}
                  {/* A system administrator creates projects anyway: the right is shown for others only. */}
                  {!u.isAdmin && u.canCreateProjects && (
                    <span className="badge" style={{ marginLeft: u.isAuditor ? 6 : 0 }} title={t("users.projectCreatorHelp")} data-testid="project-creator-badge">
                      {t("users.projectCreatorBadge")}
                    </span>
                  )}
                  {u.twoFactor && (
                    <span className="badge ok" style={{ marginLeft: 6 }} title={t("users.twoFactorOn")}>
                      {t("users.twoFactorBadge")}
                    </span>
                  )}
                </td>
                <td className="muted small" data-label={t("users.columns.lastLogin")}>
                  {lastLogin(u)}
                </td>
                <td className="row pc-actions">
                  {!isAnonymisedUser(u) && (
                    <button className="small" onClick={() => setPersonal(u.id)}>
                      {t("users.personal.open")}
                    </button>
                  )}
                  <button
                    className="small"
                    onClick={() =>
                      void prompt({
                        title: t("users.actions.setPassword"),
                        message: t("users.passwordPrompt", { name: u.name }),
                        password: true,
                        confirmLabel: t("common:actions.save"),
                      }).then((pw) => {
                        if (pw) void act(() => api.updateUser(u.id, { password: pw }));
                      })
                    }
                  >
                    {t("users.actions.setPassword")}
                  </button>
                  {u.id !== me?.id && (
                    <button className="small" onClick={() => void act(() => api.updateUser(u.id, { isAdmin: !u.isAdmin }))}>
                      {u.isAdmin ? t("users.actions.revokeAdmin") : t("users.actions.makeAdmin")}
                    </button>
                  )}
                  {!isAnonymisedUser(u) && (
                    <button
                      className="small"
                      disabled={u.pending}
                      title={u.pending ? t("users.pendingHint") : undefined}
                      onClick={() => void act(() => api.updateUser(u.id, { isAuditor: !u.isAuditor }))}
                    >
                      {u.isAuditor ? t("users.actions.revokeAuditor") : t("users.actions.makeAuditor")}
                    </button>
                  )}
                  {!u.isAdmin && !isAnonymisedUser(u) && (
                    <button
                      className="small"
                      title={t("users.projectCreatorHelp")}
                      onClick={() => void act(() => api.updateUser(u.id, { canCreateProjects: !u.canCreateProjects }))}
                    >
                      {u.canCreateProjects ? t("users.actions.revokeProjectCreator") : t("users.actions.makeProjectCreator")}
                    </button>
                  )}
                    <button
                      className="small"
                      disabled={u.pending}
                      title={u.pending ? t("users.pendingHint") : undefined}
                      onClick={() =>
                        void confirm({
                          title: t("users.actions.endSessions"),
                          message: t("users.endSessionsConfirm", { name: u.name }),
                          confirmLabel: t("users.actions.endSessions"),
                          danger: true,
                        }).then((ok) => {
                          if (ok) void act(() => securityApi.endUserSessions(u.id));
                        })
                      }
                    >
                      {t("users.actions.endSessions")}
                    </button>
                  {u.twoFactor && (
                    <button
                      className="small danger"
                      onClick={() =>
                        void confirm({
                          title: t("users.actions.resetTwoFactor"),
                          message: t("users.resetTwoFactorConfirm", { name: u.name }),
                          confirmLabel: t("users.actions.resetTwoFactor"),
                          danger: true,
                        }).then((ok) => {
                          if (ok) void act(() => securityApi.resetTwoFactor(u.id));
                        })
                      }
                    >
                      {t("users.actions.resetTwoFactor")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {personal && users?.find((u) => u.id === personal) && (
        <PersonalDataDialog
          user={users.find((u) => u.id === personal)!}
          isSelf={personal === me?.id}
          onClose={() => setPersonal(null)}
          onChanged={() => reload()}
        />
      )}
      <div className="card">
        <h2>{t("companies.title")}</h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("companies.help")}
        </p>
        {gaps && (gaps.withoutCode.length > 0 || gaps.peopleWithoutCompany > 0) && (
          <div className="notice" role="status" data-testid="company-gaps" style={{ marginBottom: 8 }}>
            {gaps.withoutCode.length > 0 && (
              <p style={{ margin: 0 }}>
                {t("companies.gaps.withoutCode", { count: gaps.withoutCode.length, names: gaps.withoutCode.slice(0, 5).map((c) => c.name).join(", ") })}
              </p>
            )}
            {gaps.peopleWithoutCompany > 0 && <p style={{ margin: 0 }}>{t("companies.gaps.peopleWithoutCompany", { count: gaps.peopleWithoutCompany })}</p>}
          </div>
        )}
        <label className="row" style={{ gap: 8, marginBottom: 8 }}>
          <span className="small">{t("companies.projectFilter.label")}</span>
          <select value={companyProject} onChange={(e) => setCompanyProject(e.target.value)} style={{ width: "auto" }}>
            <option value="">{t("companies.projectFilter.all")}</option>
            <option value={NO_PROJECT}>{t("companies.projectFilter.none")}</option>
            {companyProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} · {p.name}
              </option>
            ))}
          </select>
        </label>
        <table className="phone-cards">
          <thead>
            <tr>
              <th>{t("common:fields.company")}</th>
              <th style={{ width: 140 }}>{t("companies.columns.shortCode")}</th>
              <th style={{ minWidth: 220 }}>{t("companies.columns.address")}</th>
              <th style={{ minWidth: 200 }}>{t("common:fields.email")}</th>
              <th style={{ width: 80 }}>{t("companies.columns.people")}</th>
              <th style={{ minWidth: 140 }}>{t("companies.columns.projects")}</th>
              <th style={{ width: 90 }} aria-label={t("companies.columns.actions")} />
            </tr>
          </thead>
          <tbody>
            {shownCompanies?.map((c) => (
              <tr key={c.id} data-testid={`company-${c.name}`}>
                <td className="pc-title">{c.name}</td>
                <td data-label={t("companies.columns.shortCode")}>
                  {c.code ?? <span className="badge warn">{t("companies.gaps.noCodeBadge")}</span>}
                </td>
                <td className="small" data-label={t("companies.columns.address")} style={{ whiteSpace: "pre-line" }}>
                  {c.address || <span className="muted">{t("common:dash")}</span>}
                </td>
                <td className="small" data-label={t("common:fields.email")}>
                  {c.email || <span className="muted">{t("common:dash")}</span>}
                </td>
                <td className="pc-inline" data-label={t("companies.columns.people")}>
                  {users?.filter((u) => u.companyId === c.id).length ?? 0}
                </td>
                <td className="small" data-label={t("companies.columns.projects")} title={c.projects?.map((p) => `${p.code} · ${p.name}`).join("\n")}>
                  {c.projects?.length ? c.projects.map((p) => p.code).join(", ") : <span className="muted">{t("companies.projectFilter.none")}</span>}
                </td>
                <td className="pc-actions">
                  <button className="small" onClick={() => setEditCompany(c)} aria-label={t("companies.edit.label", { name: c.name })}>
                    {t("common:actions.edit")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <form
          className="row wrap"
          style={{ marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (company.trim())
              void act(async () => {
                await api.createCompany(company.trim(), companyCode || null);
                setCompany("");
                setCompanyCode("");
              });
          }}
        >
          <input placeholder={t("companies.placeholder.name")} value={company} onChange={(e) => setCompany(e.target.value)} />
          <input
            placeholder={t("companies.placeholder.code")}
            value={companyCode}
            maxLength={8}
            style={{ width: 130 }}
            onChange={(e) => setCompanyCode(companyCodeInput(e.target.value))}
          />
          <button>{t("common:actions.add")}</button>
        </form>
      </div>
      {csvImport && (
        <CsvImportDialog
          title={t("users.csv.title")}
          hint={t("users.csv.hint")}
          actionLabel={(n) => t("users.csv.action", { count: n })}
          options={{ companies: companies ?? [], roles: [], requirePassword: true }}
          onRun={async (row) => {
            await api.createUser({ email: row.email, name: row.name || row.email.split("@")[0]!, password: row.password, companyId: row.companyId, isAdmin: false, mustChangePassword: true });
            reload();
          }}
          onClose={() => setCsvImport(false)}
        />
      )}
      {newUser && <NewUserDialog companies={companies ?? []} onClose={() => setNewUser(false)} onCreated={reload} />}
      {editCompany && (
        <CompanyEditDialog
          company={editCompany}
          onClose={() => setEditCompany(null)}
          onSaved={() => {
            reloadCompanies();
            reload();
          }}
        />
      )}
    </div>
  );
}

/** External document links (docs/features/DOCUMENT_SHARING.md): the switch for the whole installation and the longest life of a link. */
function SharingSettingsCard({ onError }: { onError(message: string | null): void }) {
  const { t } = useTranslation(["admin", "common"]);
  const { data, reload } = useLoad(() => shareApi.adminSettings(), []);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const save = (body: { externalLinksEnabled?: boolean; maxDays?: number }) => {
    setBusy(true);
    onError(null);
    shareApi
      .updateAdminSettings(body)
      .then(reload, (err: Error) => onError(err.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="card" data-testid="sharing-settings">
      <h2 style={{ margin: 0 }}>{t("sharing.title")}</h2>
      <p className="muted small" style={{ margin: "6px 0 8px" }}>
        {t("sharing.description")}
      </p>
      <label className="row" style={{ color: "var(--text)", fontSize: 13, margin: 0 }}>
        <input type="checkbox" style={{ width: "auto" }} checked={data.externalLinksEnabled} disabled={busy} onChange={(e) => save({ externalLinksEnabled: e.target.checked })} />{" "}
        {t("sharing.enabled")}
      </label>
      <label className="row" style={{ color: "var(--text)", fontSize: 13, margin: "8px 0 0" }}>
        {t("sharing.maxDays")}
        <select style={{ width: "auto" }} value={data.maxDays} disabled={busy} onChange={(e) => save({ maxDays: Number(e.target.value) })}>
          {[7, 14, 30, 90, 180, 365].map((d) => (
            <option key={d} value={d}>
              {t("sharing.days", { count: d })}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/** Who may invite people without an account (docs/features/INVITATIONS.md); project administrators: off by default. */
function InvitationSettingsCard({ onError }: { onError(message: string | null): void }) {
  const { t } = useTranslation(["admin", "common"]);
  const { data, reload } = useLoad(() => invitationsApi.settings(), []);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const save = (change: Partial<InvitationSettings>) => {
    setBusy(true);
    onError(null);
    invitationsApi
      .updateSettings(change)
      .then(reload, (err: Error) => onError(err.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="card" data-testid="invitation-settings">
      <h2 style={{ margin: 0 }}>{t("invitations.title")}</h2>
      <p className="muted small" style={{ margin: "6px 0 8px" }}>
        {t("invitations.description")}
      </p>
      <label className="row" style={{ color: "var(--text)", fontSize: 13, margin: 0 }}>
        <input
          type="checkbox"
          style={{ width: "auto" }}
          checked={data.projectAdminsMayInvite}
          disabled={busy}
          onChange={(e) => save({ projectAdminsMayInvite: e.target.checked })}
        />{" "}
        {t("invitations.projectAdmins")}
      </label>
      <h3 style={{ margin: "14px 0 0", fontSize: 14 }}>{t("invitations.pickerScope.title")}</h3>
      <p className="muted small" style={{ margin: "4px 0 6px" }}>
        {t("invitations.pickerScope.help")}
      </p>
      <select
        data-testid="member-picker-scope"
        value={data.memberPickerScope}
        disabled={busy}
        aria-label={t("invitations.pickerScope.title")}
        onChange={(e) => save({ memberPickerScope: e.target.value as MemberPickerScope })}
      >
        {MEMBER_PICKER_SCOPES.map((scope) => (
          <option key={scope} value={scope}>
            {t(`invitations.pickerScope.options.${scope}`)}
          </option>
        ))}
      </select>
    </div>
  );
}

function GoogleDomainCard({ onError }: { onError(message: string | null): void }) {
  const { t } = useTranslation(["admin", "common"]);
  const { data, reload } = useLoad(() => api.googleAuthSettings(), []);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(next: GoogleAuthSettings) {
    setBusy(true);
    onError(null);
    try {
      await api.updateGoogleAuthSettings(next);
      reload();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addDomain() {
    const raw = draft.trim();
    if (!raw || !data) return;
    await save({ ...data, domains: [...data.domains, raw] });
    setDraft("");
  }

  if (!data) {
    return (
      <div className="card">
        <h2 style={{ margin: 0 }}>{t("googleDomain.title")}</h2>
        <LoadingIndicator />
      </div>
    );
  }
  return (
    <div className="card">
      <div className="row wrap" style={{ marginBottom: 8, gap: 12 }}>
        <div style={{ flex: "1 1 280px" }}>
          <h2 style={{ margin: 0 }}>{t("googleDomain.title")}</h2>
          <p className="muted small" style={{ margin: "6px 0 0" }}>
            {t("googleDomain.description")}
          </p>
        </div>
        <label className="row" style={{ color: "var(--text)", fontSize: 13, margin: 0 }}>
          <input
            type="checkbox"
            style={{ width: "auto" }}
            checked={data.domainAllowlistEnabled}
            disabled={busy}
            onChange={(e) => void save({ ...data, domainAllowlistEnabled: e.target.checked })}
          />{" "}
          {t("googleDomain.options.autoCreate")}
        </label>
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        {data.domains.length === 0 ? (
          <span className="muted small">{t("googleDomain.empty")}</span>
        ) : (
          data.domains.map((domain) => (
            <span key={domain} className="badge info" style={{ gap: 8 }}>
              @{domain}
              <button
                type="button"
                className="small"
                disabled={busy}
                onClick={() => void save({ ...data, domains: data.domains.filter((item) => item !== domain) })}
              >
                {t("common:actions.delete")}
              </button>
            </span>
          ))
        )}
      </div>
      <form
        className="row wrap"
        style={{ marginTop: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          void addDomain();
        }}
      >
        <input
          placeholder={t("googleDomain.placeholder")}
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          aria-label={t("googleDomain.inputLabel")}
        />
        <button type="submit" disabled={busy || !draft.trim()}>
          {t("googleDomain.actions.addDomain")}
        </button>
      </form>
    </div>
  );
}

function NewUserDialog({ companies, onClose, onCreated }: { companies: CompanyDto[]; onClose(): void; onCreated(): void }) {
  const { t, i18n } = useTranslation(["admin", "common"]);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [isAuditor, setIsAuditor] = useState(false);
  const [canCreateProjects, setCanCreateProjects] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kapasite (docs/onprem/capacity.md §5): warn before the account pushes the server past its tier; never blocks.
  const { data: capacity } = useLoad(() => api.adminCapacity(), []);
  const after = capacity ? usersFinding(capacity.hardware, capacity.counts.registered + 1, i18n.language) : null;
  return (
    <Dialog title={t("newUser.title")} onClose={onClose}>
      {after && after.level !== "ok" && (
        <p className={after.level === "danger" ? "error" : "notice"} style={{ marginTop: 0 }} data-testid="capacity-user-warning">
          {t("newUser.capacityWarning", { finding: after.title, action: after.action })}
        </p>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.createUser({ email, name, password, companyId: companyId || null, isAdmin, isAuditor, canCreateProjects: !isAdmin && canCreateProjects });
            onCreated();
            onClose();
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        <label>{t("newUser.fields.fullName")}</label>
        <input value={name} onChange={(e) => setName(e.target.value)} required />
        <label>{t("common:fields.email")}</label>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <label>{t("newUser.fields.initialPassword")}</label>
        <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <label>{t("common:fields.company")}</label>
        <select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
          <option value="">{t("common:dash")}</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <label className="row" style={{ color: "var(--text)", fontSize: 13 }}>
          <input type="checkbox" style={{ width: "auto" }} checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} />{" "}
          {t("newUser.fields.systemAdmin")}
        </label>
        <label className="row" style={{ color: "var(--text)", fontSize: 13 }}>
          <input type="checkbox" style={{ width: "auto" }} checked={isAuditor} onChange={(e) => setIsAuditor(e.target.checked)} />{" "}
          {t("newUser.fields.auditor")}
        </label>
        {!isAdmin && (
          <label className="row" style={{ color: "var(--text)", fontSize: 13 }}>
            <input type="checkbox" style={{ width: "auto" }} checked={canCreateProjects} onChange={(e) => setCanCreateProjects(e.target.checked)} />{" "}
            {t("newUser.fields.projectCreator")}
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            {t("common:actions.cancel")}
          </button>
          <button className="primary">{t("common:actions.create")}</button>
        </div>
      </form>
    </Dialog>
  );
}
