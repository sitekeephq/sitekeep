import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export interface ColumnDef {
  key: string;
  label: string;
  /** Always shown (not in the chooser's list). */
  fixed?: boolean;
}

/** Shown columns of a list, remembered per browser under `storageKey` (storage may be blocked). */
export function useColumnPrefs(storageKey: string, all: readonly ColumnDef[], defaults: readonly string[]) {
  const [shown, setShown] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (Array.isArray(parsed)) return parsed.filter((k): k is string => typeof k === "string" && all.some((c) => c.key === k));
    } catch {
      /* not remembered */
    }
    return [...defaults];
  });
  const set = (next: string[]) => {
    setShown(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* not remembered */
    }
  };
  const visible = (key: string) => all.find((c) => c.key === key)?.fixed || shown.includes(key);
  return { visible, shown, set };
}

/** "Sütunlar" button with a checkbox popover. */
export function ColumnChooser({ columns, shown, onChange }: { columns: readonly ColumnDef[]; shown: readonly string[]; onChange(next: string[]): void }) {
  const { t } = useTranslation("shell");
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="filter-pop-wrap" ref={wrap}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog">
        {t("columnChooser.button")}
      </button>
      {open && (
        <div className="filter-pop" role="dialog" aria-label={t("columnChooser.button")}>
          {columns
            .filter((c) => !c.fixed)
            .map((c) => (
              <label key={c.key} style={{ display: "flex", gap: 8, alignItems: "center", margin: "4px 0" }}>
                <input
                  type="checkbox"
                  checked={shown.includes(c.key)}
                  onChange={(e) => onChange(e.target.checked ? [...shown, c.key] : shown.filter((k) => k !== c.key))}
                />
                {c.label}
              </label>
            ))}
        </div>
      )}
    </div>
  );
}
