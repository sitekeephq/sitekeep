/**
 * Security classes (ISO 19650-5, #279; docs/features/SECURITY_CLASSES.md): the badge shown in lists,
 * the viewer and the send dialogs, the select of the folder and file dialogs, and the watermark
 * laid over viewers when the class asks for one. The server decides every rule; these only show it.
 */
import { useTranslation } from "react-i18next";
import { baseSecurityClass, type SecurityClassDto, type SecurityClassFields } from "@sitekeep/shared";
import { useLoad } from "../../../app/context/project";
import { documentsApi } from "../api";

/** The project's classes (least restricted first); null while loading. */
export function useSecurityClasses(projectId: string | undefined): SecurityClassDto[] | null {
  const { data } = useLoad(() => (projectId ? documentsApi.securityClasses(projectId) : Promise.resolve([])), [projectId]);
  return data ?? null;
}

function tone(c: Pick<SecurityClassDto, "hideFromOthers" | "restrictDownload" | "restrictShare" | "restrictOutbound"> | undefined): string {
  if (!c) return "";
  if (c.hideFromOthers || c.restrictDownload) return "danger";
  if (c.restrictShare || c.restrictOutbound) return "warn";
  return "";
}

/**
 * The class of a file or folder. Nothing for the least restricted class unless `always`, so lists show
 * only what needs attention ("Açık" everywhere would be noise).
 */
export function SecurityClassBadge({
  item,
  classes,
  always = false,
}: {
  item: SecurityClassFields | null | undefined;
  classes?: SecurityClassDto[] | null;
  always?: boolean;
}) {
  const { t } = useTranslation("documents");
  if (!item?.securityClass) return null;
  const cls = classes?.find((c) => c.code === item.securityClass);
  if (!always && classes?.length && baseSecurityClass(classes).code === item.securityClass) return null;
  if (!always && !classes && item.securityClass === "open") return null;
  const inherited = item.securityClassOwn ? "" : ` ${t("securityClass.inheritedSuffix")}`;
  return (
    <span
      className={`badge ${tone(cls) || (item.securityClass === "sensitive" ? "danger" : item.securityClass === "internal" ? "warn" : "")}`}
      data-testid="security-class"
      title={`${t("securityClass.label")}: ${item.securityClassName ?? cls?.name ?? item.securityClass}${inherited}`}
    >
      {item.securityClassName ?? cls?.name ?? item.securityClass}
    </span>
  );
}

/**
 * Select of a folder's or file's own class: "inherited" (empty) or a class. Lower classes than the
 * inherited one are offered to project administrators only (the server checks it as well).
 */
export function SecurityClassSelect({
  classes,
  value,
  inherited,
  current,
  isProjectAdmin,
  onChange,
  inheritLabel,
}: {
  classes: SecurityClassDto[] | null;
  /** The own class, "" = inherited. */
  value: string;
  /** Name of the class it inherits (shown in the "inherited" option). */
  inherited: string | null;
  /** The effective class now: options below it are for administrators only. */
  current: string | null;
  isProjectAdmin: boolean;
  onChange: (code: string) => void;
  inheritLabel?: string;
}) {
  const { t } = useTranslation("documents");
  const rankOf = (code: string | null) => classes?.find((c) => c.code === code)?.rank ?? 0;
  const currentRank = rankOf(current);
  return (
    <>
      <label>{t("securityClass.label")}</label>
      <select aria-label={t("securityClass.label")} data-testid="security-class-select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled={!isProjectAdmin && !!inherited && rankOf(inherited) < currentRank}>
          {inheritLabel ?? t("securityClass.inherit", { name: inherited ?? "—" })}
        </option>
        {(classes ?? []).map((c) => (
          <option key={c.code} value={c.code} disabled={!isProjectAdmin && c.code !== current && (c.rank < currentRank || c.hideFromOthers)}>
            {c.name}
          </option>
        ))}
      </select>
      <p className="muted small" style={{ marginTop: 2 }}>
        {t(isProjectAdmin ? "securityClass.helpAdmin" : "securityClass.help")}
      </p>
    </>
  );
}

/** The class's watermark (class · person · time) repeated over the viewer; nothing without one. */
export function SecurityWatermark({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <div className="security-watermark" aria-hidden="true" data-testid="security-watermark">
      {Array.from({ length: 12 }, (_, i) => (
        <span key={i}>{text}</span>
      ))}
    </div>
  );
}
