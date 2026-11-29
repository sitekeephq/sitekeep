import { useState } from "react";
import { useTranslation } from "react-i18next";
import { companyCodeInput, type CompanyDto } from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { Dialog } from "../../../shared/ui/Dialog";

/**
 * Administration -> Companies -> Düzenle (#207 P2): one form for name, short code, address and e-mail that saves
 * only on "Kaydet" (the inline fields saved on every blur). The server checks name and code are free.
 */
export function CompanyEditDialog({ company, onClose, onSaved }: { company: CompanyDto; onClose(): void; onSaved(): void }) {
  const { t } = useTranslation(["admin", "common"]);
  const [name, setName] = useState(company.name);
  const [code, setCode] = useState(company.code ?? "");
  const [address, setAddress] = useState(company.address ?? "");
  const [email, setEmail] = useState(company.email ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changed =
    name.trim() !== company.name || code !== (company.code ?? "") || address.trim() !== (company.address ?? "") || email.trim() !== (company.email ?? "");

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.updateCompany(company.id, {
        ...(name.trim() !== company.name ? { name: name.trim() } : {}),
        ...(code !== (company.code ?? "") ? { code: code || null } : {}),
        ...(address.trim() !== (company.address ?? "") ? { address: address.trim() || null } : {}),
        ...(email.trim() !== (company.email ?? "") ? { email: email.trim() || null } : {}),
      });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Dialog title={t("companies.edit.title", { name: company.name })} onClose={onClose}>
      <form
        className="stack"
        data-testid="company-edit"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && name.trim() && !busy) void save();
        }}
      >
        <label htmlFor="company-edit-name">{t("companies.edit.name")}</label>
        <input id="company-edit-name" autoFocus required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="company-edit-code">{t("companies.columns.shortCode")}</label>
        <input
          id="company-edit-code"
          maxLength={8}
          value={code}
          placeholder={t("companies.placeholder.code")}
          aria-describedby="company-edit-code-help"
          onChange={(e) => setCode(companyCodeInput(e.target.value))}
        />
        <p id="company-edit-code-help" className="muted small" style={{ margin: 0 }}>
          {t("companies.edit.codeHelp")}
        </p>
        <label htmlFor="company-edit-address">{t("companies.columns.address")}</label>
        <textarea id="company-edit-address" rows={3} maxLength={1000} value={address} onChange={(e) => setAddress(e.target.value)} />
        <label htmlFor="company-edit-email">{t("common:fields.email")}</label>
        <input id="company-edit-email" type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            {t("common:actions.cancel")}
          </button>
          <button type="submit" className="primary" disabled={!changed || !name.trim() || busy}>
            {t("common:actions.save")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
