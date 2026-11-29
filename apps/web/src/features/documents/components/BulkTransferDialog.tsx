import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FolderSearchHitDto } from "@sitekeep/shared";
import { documentsApi } from "../api";
import { showToast } from "../../../shared/ui/Toast";
import { Dialog } from "../../../shared/ui/Dialog";
import { LoadingSpinner } from "../../../shared/ui/LoadingIndicator";
import { FolderPicker } from "./FolderPicker";

interface Result {
  id: string;
  name: string;
  error?: string;
}

/**
 * Moves or copies the selected files into one folder. Each file is its own request (the server checks the
 * permissions, the naming standard and the ISO 19650 rules per file), so one that is refused does not stop the
 * others; the dialog lists what could not be done.
 */
export function BulkTransferDialog({
  projectId,
  mode,
  files,
  onClose,
  onDone,
}: {
  projectId: string;
  mode: "move" | "copy";
  files: { id: string; name: string; folderId: string }[];
  onClose(): void;
  /** Called once when at least one file was moved / copied. */
  onDone(): void;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const [target, setTarget] = useState<FolderSearchHitDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<Result[] | null>(null);

  const movable = files.filter((f) => mode === "copy" || f.folderId !== target?.id);

  async function submit() {
    if (!target) return;
    setBusy(true);
    const out: Result[] = [];
    for (const f of movable) {
      try {
        if (mode === "move") await documentsApi.updateFile(projectId, f.id, { folderId: target.id });
        else await documentsApi.copyFile(projectId, f.id, { folderId: target.id, name: f.name });
        out.push({ id: f.id, name: f.name });
      } catch (e) {
        out.push({ id: f.id, name: f.name, error: (e as Error).message });
      }
      setProgress(out.length);
    }
    setBusy(false);
    setResults(out);
    if (out.some((r) => !r.error)) onDone();
    const moved = mode === "move" ? movable.filter((f) => out.some((r) => r.id === f.id && !r.error)) : [];
    if (moved.length)
      showToast({
        message: t("undo.filesMoved", { count: moved.length, folder: target.name }),
        undo: async () => {
          for (const f of moved) await documentsApi.updateFile(projectId, f.id, { folderId: f.folderId });
          onDone();
        },
      });
  }

  const failed = results?.filter((r) => r.error) ?? [];
  return (
    <Dialog title={t(mode === "move" ? "bulk.moveTitle" : "bulk.copyTitle", { count: files.length })} onClose={() => !busy && onClose()}>
      {results ? (
        <>
          <p data-testid="bulk-transfer-summary">
            {t(mode === "move" ? "bulk.movedSummary" : "bulk.copiedSummary", { done: results.length - failed.length, total: results.length })}
          </p>
          {failed.length > 0 && (
            <ul className="bulk-delete-list" data-testid="bulk-transfer-failed">
              {failed.map((f) => (
                <li key={f.id}>
                  {f.name}: {f.error}
                </li>
              ))}
            </ul>
          )}
          <div className="dialog-actions">
            <button className="primary" onClick={onClose}>
              {t("common:actions.close")}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">{t("bulk.transferHint", { count: files.length })}</p>
          <label>{t("transfer.target")}</label>
          <FolderPicker projectId={projectId} value={target?.id ?? ""} onChange={setTarget} disabled={busy} />
          {target && (
            <p className="small" data-testid="bulk-target">
              {t("bulk.targetChosen", { path: target.path.join(" / ") })}
            </p>
          )}
          {target && movable.length < files.length && <p className="muted small">{t("bulk.alreadyThere", { count: files.length - movable.length })}</p>}
          <div className="dialog-actions">
            <button disabled={busy} onClick={onClose}>
              {t("common:actions.cancel")}
            </button>
            <button className="primary" disabled={busy || !target || !movable.length} data-testid="bulk-transfer-go" onClick={() => void submit()}>
              {busy ? (
                <>
                  <LoadingSpinner className="small" /> {progress}/{movable.length}
                </>
              ) : (
                t(mode === "move" ? "bulk.moveGo" : "bulk.copyGo", { count: movable.length })
              )}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
