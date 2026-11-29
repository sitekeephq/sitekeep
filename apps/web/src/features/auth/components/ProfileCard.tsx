/**
 * Hesabım → profile card (#207 P3): initials, name, e-mail, company, job title and phone (editable), the
 * sign-in before this one, two-factor state, and the projects with the user's roles.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { MyProfileDto } from "@sitekeep/shared";
import { get, patch } from "../../../shared/api/client";
import { formatDate } from "../../../shared/lib/format";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const last = parts.length > 1 ? parts[parts.length - 1]![0]! : "";
  return (first + last).toLocaleUpperCase("tr");
}

export function ProfileCard() {
  const { t } = useTranslation(["auth", "common"]);
  const [p, setP] = useState<MyProfileDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [phone, setPhone] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    get<MyProfileDto>("/me/profile").then(
      (r) => alive && setP(r),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, []);

  if (error) return <div className="card error">{error}</div>;
  if (!p) return <div className="card"><LoadingIndicator compact /></div>;

  async function save() {
    setMsg(null);
    try {
      const r = await patch<{ title: string | null; phone: string | null }>("/me/profile", { title, phone });
      setP((cur) => (cur ? { ...cur, ...r } : cur));
      setEditing(false);
      setMsg({ ok: true, text: t("account.profile.saved") });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  return (
    <section className="card profile-card" aria-labelledby="profile-card-name" data-testid="profile-card">
      <div className="profile-card-head">
        <span className="profile-avatar" aria-hidden="true">
          {initials(p.name)}
        </span>
        <div style={{ minWidth: 0 }}>
          <h2 id="profile-card-name" style={{ margin: 0 }}>
            {p.name}
          </h2>
          <div className="muted" style={{ overflowWrap: "anywhere" }}>
            {p.email}
          </div>
          <div className="small">
            {[p.title, p.companyName].filter(Boolean).join(" · ") || <span className="muted">{t("account.profile.noCompany")}</span>}
            {p.isAdmin && <span className="badge" style={{ marginLeft: 6 }}>{t("account.profile.admin")}</span>}
          </div>
        </div>
      </div>
      <dl className="profile-facts">
        <div>
          <dt>{t("account.profile.phone")}</dt>
          <dd>{p.phone ?? "—"}</dd>
        </div>
        <div>
          <dt>{t("account.profile.lastLogin")}</dt>
          <dd>{p.lastLoginAt ? formatDate(p.lastLoginAt) : "—"}</dd>
        </div>
        <div>
          <dt>{t("account.profile.twoFactor")}</dt>
          <dd>{p.twoFactor ? t("account.profile.on") : t("account.profile.off")}</dd>
        </div>
      </dl>
      {editing ? (
        <form
          className="row wrap"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="stack-label">
            <span className="small">{t("account.profile.title")}</span>
            <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="stack-label">
            <span className="small">{t("account.profile.phone")}</span>
            <input value={phone} maxLength={40} inputMode="tel" onChange={(e) => setPhone(e.target.value)} />
          </label>
          <div className="row">
            <button type="button" onClick={() => setEditing(false)}>
              {t("common:actions.cancel")}
            </button>
            <button className="primary">{t("common:actions.save")}</button>
          </div>
        </form>
      ) : (
        <button
          className="small"
          onClick={() => {
            setTitle(p.title ?? "");
            setPhone(p.phone ?? "");
            setEditing(true);
          }}
        >
          {t("account.profile.edit")}
        </button>
      )}
      {msg && <p className={msg.ok ? "success" : "error"}>{msg.text}</p>}
      <h3 style={{ marginBottom: 4 }}>{t("account.profile.projects", { count: p.projects.length })}</h3>
      {p.projects.length === 0 ? (
        <p className="muted small">{t("account.profile.noProjects")}</p>
      ) : (
        <ul className="profile-projects">
          {p.projects.map((pr) => (
            <li key={pr.id}>
              <Link to={`/projects/${pr.id}/today`}>
                <strong>{pr.code}</strong> {pr.name}
              </Link>
              <span className="muted small">
                {[pr.isProjectAdmin ? t("account.profile.projectAdmin") : null, ...pr.roles, pr.companyName].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
