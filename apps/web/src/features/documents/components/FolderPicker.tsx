import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FolderSearchHitDto } from "@sitekeep/shared";
import { documentsApi } from "../api";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";

const LIMIT = 100;

/**
 * Picks a target folder (one the caller may upload to) by searching all folders of the project: one request per
 * search, so it stays fast for projects with thousands of folders.
 */
export function FolderPicker({
  projectId,
  value,
  onChange,
  disabled,
}: {
  projectId: string;
  value: string;
  onChange(folder: FolderSearchHitDto): void;
  disabled?: boolean;
}) {
  const { t } = useTranslation("documents");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ folders: FolderSearchHitDto[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    const timer = setTimeout(
      () => {
        documentsApi.folderSearch(projectId, q.trim(), { upload: true, limit: LIMIT }, ctl.signal).then(
          (r) => {
            setHits(r);
            setError(null);
          },
          (e: Error) => {
            if (!ctl.signal.aborted) setError(e.message);
          },
        );
      },
      q ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [projectId, q]);

  return (
    <div className="folder-picker">
      <input
        type="search"
        value={q}
        disabled={disabled}
        placeholder={t("picker.searchPlaceholder")}
        aria-label={t("picker.search")}
        data-testid="folder-picker-search"
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="folder-picker-list" role="listbox" aria-label={t("picker.list")}>
        {error && <p className="error small">{error}</p>}
        {!hits && !error && <LoadingIndicator compact />}
        {hits && !hits.folders.length && <p className="muted small">{t("picker.noMatch")}</p>}
        {hits?.folders.map((f) => (
          <button
            key={f.id}
            type="button"
            role="option"
            aria-selected={f.id === value}
            disabled={disabled}
            className={`folder-picker-item${f.id === value ? " selected" : ""}`}
            onClick={() => onChange(f)}
          >
            <span className="folder-picker-name">{f.name}</span>
            {f.path.length > 1 && <span className="muted small folder-picker-path">{f.path.slice(0, -1).join(" / ")}</span>}
          </button>
        ))}
        {hits && hits.total > hits.folders.length && <p className="muted small">{t("picker.more", { count: hits.total - hits.folders.length })}</p>}
      </div>
    </div>
  );
}
