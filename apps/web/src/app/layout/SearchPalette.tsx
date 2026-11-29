/**
 * Project search (Ctrl+K, #207): one box for file codes and names, issue and work numbers and
 * titles and model elements, grouped by type. The server applies the caller's permissions; this only
 * shows what comes back. Arrow keys move, Enter opens, Esc closes.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PROJECT_SEARCH_MIN, type ProjectSearchDto } from "@sitekeep/shared";
import { projectSearchApi } from "../../shared/api/api-project-search";

interface Row {
  key: string;
  group: "files" | "issues" | "works" | "elements";
  title: string;
  detail: string;
  to: string;
}

export function SearchPalette({ projectId, onClose }: { projectId: string; onClose(): void }) {
  const { t } = useTranslation("shell");
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [data, setData] = useState<ProjectSearchDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const term = q.trim();
    if (term.length < PROJECT_SEARCH_MIN) {
      setData(null);
      setError(null);
      return;
    }
    let stale = false;
    setBusy(true);
    const timer = setTimeout(() => {
      projectSearchApi
        .search(projectId, term)
        .then((r) => {
          if (stale) return;
          setData(r);
          setError(null);
          setActive(0);
        })
        .catch((e: Error) => !stale && setError(e.message))
        .finally(() => !stale && setBusy(false));
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q, projectId]);

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const base = `/projects/${projectId}`;
    return [
      ...data.files.map((f): Row => ({ key: `f${f.id}`, group: "files", title: f.name, detail: f.folderPath, to: `${base}/files/${f.id}` })),
      ...data.issues.map((i): Row => ({ key: `i${i.id}`, group: "issues", title: `#${i.number} ${i.title}`, detail: i.status, to: `${base}/issues/${i.id}` })),
      ...data.works.map((w): Row => ({ key: `w${w.id}`, group: "works", title: `${w.number} ${w.title}`, detail: w.typeName, to: `${base}/works/${w.id}` })),
      ...data.elements.map(
        (e): Row => ({
          key: `e${e.versionId}${e.guid}`,
          group: "elements",
          title: e.name || e.guid,
          detail: [e.property !== undefined ? `${e.property} = ${String(e.value ?? "")}` : null, e.cls, e.storey, e.fileName].filter(Boolean).join(" · "),
          to: `${base}/viewer?v=${encodeURIComponent(e.versionId)}&select=${encodeURIComponent(e.guid)}`,
        }),
      ),
    ];
  }, [data, projectId]);

  function open(row: Row | undefined) {
    if (!row) return;
    onClose();
    navigate(row.to);
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, rows.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      open(rows[active]);
    }
  }

  const groups = (["files", "issues", "works", "elements"] as const).filter((g) => rows.some((r) => r.group === g));
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide search-palette" role="dialog" aria-modal="true" aria-label={t("search.title")} onKeyDown={onKey}>
        <input
          ref={input}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("search.placeholder")}
          aria-label={t("search.title")}
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls="project-search-results"
          aria-activedescendant={rows[active] ? `ps-${rows[active]!.key}` : undefined}
        />
        <div id="project-search-results" role="listbox" aria-label={t("search.results")} style={{ maxHeight: "60vh", overflow: "auto", marginTop: 8 }}>
          {error && <p className="error">{error}</p>}
          {!error && busy && !data && <p className="muted small">{t("search.searching")}</p>}
          {!error && data && !rows.length && <p className="muted small">{t("search.none")}</p>}
          {groups.map((g) => (
            <div key={g}>
              <h4 style={{ margin: "10px 0 4px" }}>{t(`search.groups.${g}`)}</h4>
              {rows.map((r, i) =>
                r.group !== g ? null : (
                  <div
                    key={r.key}
                    id={`ps-${r.key}`}
                    role="option"
                    aria-selected={i === active}
                    className={`row${i === active ? " selected" : ""}`}
                    style={{ cursor: "pointer", padding: "6px 8px", gap: 8, background: i === active ? "var(--hover, rgba(127,127,127,.15))" : undefined }}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => open(r)}
                  >
                    <span>{r.title}</span>
                    <span className="spacer" />
                    <span className="muted small">{r.detail}</span>
                  </div>
                ),
              )}
            </div>
          ))}
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>
          {t("search.hint")}
        </p>
      </div>
    </div>
  );
}
