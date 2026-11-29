import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { documentsApi } from "../api";
import { Dialog } from "../../../shared/ui/Dialog";
import { LoadingSpinner } from "../../../shared/ui/LoadingIndicator";
import { FolderPicker } from "./FolderPicker";

export function FileTransferDialog({
  projectId,
  currentFolderId,
  fileId,
  fileName,
  mode,
  onClose,
  onDone,
}: {
  projectId: string;
  currentFolderId: string;
  fileId: string;
  fileName: string;
  mode: "move" | "copy";
  onClose(): void;
  onDone(folderId: string): void;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const [folderId, setFolderId] = useState(currentFolderId);
  const [targetPath, setTargetPath] = useState<string | null>(null);
  const [name, setName] = useState(fileName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The folder the file is in is the starting choice; its path is read once (the picker lists up to 100 matches).
  useEffect(() => {
    documentsApi.folder(projectId, currentFolderId).then(
      (f) => setTargetPath(f.path.map((p) => p.name).join(" / ")),
      () => undefined,
    );
  }, [projectId, currentFolderId]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (mode === "move") await documentsApi.updateFile(projectId, fileId, { folderId });
      else await documentsApi.copyFile(projectId, fileId, { folderId, name: name.trim() });
      onDone(folderId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const movingNowhere = mode === "move" && folderId === currentFolderId;
  return (
    <Dialog title={mode === "move" ? t("transfer.moveTitle") : t("transfer.copyTitle")} onClose={() => !busy && onClose()}>
      <p className="muted small">
        <Trans t={t} i18nKey="transfer.hint" values={{ name: fileName }} components={{ b: <strong /> }} />
      </p>
      <label>{t("transfer.target")}</label>
      <FolderPicker
        projectId={projectId}
        value={folderId}
        disabled={busy}
        onChange={(f) => {
          setFolderId(f.id);
          setTargetPath(f.path.join(" / "));
        }}
      />
      {targetPath && <p className="small">{t("bulk.targetChosen", { path: targetPath })}</p>}
      {mode === "copy" && (
        <>
          <label>{t("transfer.copyName")}</label>
          <input value={name} onChange={(e) => setName(e.target.value)} disabled={busy} />
        </>
      )}
      {movingNowhere && <p className="muted small">{t("transfer.alreadyHere")}</p>}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button disabled={busy} onClick={onClose}>{t("common:actions.cancel")}</button>
        <button
          className="primary"
          disabled={busy || movingNowhere || (mode === "copy" && !name.trim())}
          onClick={() => void submit()}
        >
          {busy ? <LoadingSpinner className="small" /> : mode === "move" ? t("transfer.actions.move") : t("common:actions.copy")}
        </button>
      </div>
    </Dialog>
  );
}
