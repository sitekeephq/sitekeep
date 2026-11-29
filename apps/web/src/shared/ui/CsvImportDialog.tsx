/**
 * CSV import of people (#207): choose a file, see every row with its problems, and only then press
 * the button. Nothing is sent or created before that press; rows with problems are never acted on.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { parseMemberCsv, type MemberCsvOptions, type MemberCsvResult, type MemberCsvRow } from "@sitekeep/shared";
import { Dialog } from "./Dialog";
import { readTextFile } from "../lib/csv-file";

export function CsvImportDialog({
  title,
  hint,
  actionLabel,
  options,
  onRun,
  onClose,
}: {
  title: string;
  hint: string;
  /** Label of the explicit button, with the number of rows it will act on. */
  actionLabel: (count: number) => string;
  options: MemberCsvOptions;
  /** Acts on one valid row; throws a readable Error to report it. */
  onRun(row: MemberCsvRow): Promise<void>;
  onClose(): void;
}) {
  const { t } = useTranslation("common");
  const [parsed, setParsed] = useState<MemberCsvResult | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const valid = parsed?.rows.filter((r) => !r.errors.length && outcome[r.line] === undefined) ?? [];

  async function choose(file: File | undefined) {
    setOutcome({});
    setParsed(null);
    setFileError(null);
    if (!file) return;
    try {
      const result = parseMemberCsv(await readTextFile(file), options);
      if (result.fileError && !result.rows.length) setFileError(t(`csvImport.file.${result.fileError}`));
      else setParsed(result);
    } catch (e) {
      setFileError((e as Error).message);
    }
  }

  async function run() {
    setBusy(true);
    const done: Record<number, string> = { ...outcome };
    for (const row of valid) {
      try {
        await onRun(row);
        done[row.line] = "";
      } catch (e) {
        done[row.line] = (e as Error).message || t("csvImport.failed");
      }
      setOutcome({ ...done });
    }
    setBusy(false);
  }

  return (
    <Dialog title={title} onClose={onClose} wide>
      <p className="muted small" style={{ marginTop: 0 }}>
        {hint}
      </p>
      <input type="file" accept=".csv,text/csv,text/plain" aria-label={t("csvImport.chooseFile")} onChange={(e) => void choose(e.target.files?.[0])} />
      {fileError && <p className="error">{fileError}</p>}
      {parsed && (
        <>
          {parsed.fileError === "tooManyRows" && <p className="error">{t("csvImport.file.tooManyRows")}</p>}
          <table style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>{t("csvImport.line")}</th>
                <th>{t("fields.email")}</th>
                <th>{t("fields.name")}</th>
                <th>{t("csvImport.result")}</th>
              </tr>
            </thead>
            <tbody>
              {parsed.rows.map((r) => (
                <tr key={r.line}>
                  <td>{r.line}</td>
                  <td>{r.email}</td>
                  <td>{r.name}</td>
                  <td>
                    {r.errors.length ? (
                      <span className="error small">{r.errors.map((e) => t(`csvImport.errors.${e.code}`, { value: e.value ?? "" })).join(" · ")}</span>
                    ) : outcome[r.line] === undefined ? (
                      <span className="muted small">{t("csvImport.ready")}</span>
                    ) : outcome[r.line] === "" ? (
                      <span className="badge ok">{t("csvImport.done")}</span>
                    ) : (
                      <span className="error small">{outcome[r.line]}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          {t("actions.close")}
        </button>
        <button className="primary" type="button" disabled={busy || !valid.length} onClick={() => void run()}>
          {actionLabel(valid.length)}
        </button>
      </div>
    </Dialog>
  );
}
