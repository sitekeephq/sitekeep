import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";

export interface ColumnDef {
  key: string;
  label: string;
  /** Always shown (not in the chooser's list). */
  fixed?: boolean;
}

/**
 * Shown columns of a list, remembered per browser under `storageKey` as a JSON array of keys
 * (storage may be blocked; then `defaults` for this visit). `defaults` is also what "reset" restores.
 */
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
  const visible = (key: string) => !!all.find((c) => c.key === key)?.fixed || shown.includes(key);
  const toggle = (key: string, on: boolean) => set(on ? (shown.includes(key) ? shown : [...shown, key]) : shown.filter((k) => k !== key));
  const reset = () => set([...defaults]);
  return { visible, shown, set, toggle, reset };
}

/**
 * The one "Sütunlar" button of every list (documents, issues, works, forms): a popover with a checkbox
 * per optional column and, when `onReset` is given, a reset button. Columns marked `fixed` are not listed.
 * Each page keeps its own storage; this is only the control.
 */
export function ColumnChooser({
  columns,
  shown,
  onToggle,
  onReset,
  resetLabel,
}: {
  columns: readonly ColumnDef[];
  /** Shown keys, or a predicate. */
  shown: readonly string[] | ((key: string) => boolean);
  onToggle(key: string, on: boolean): void;
  onReset?(): void;
  /** Text of the reset button (default "Hepsini göster"). */
  resetLabel?: string;
}) {
  const { t } = useTranslation("shell");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const isShown = typeof shown === "function" ? shown : (key: string) => shown.includes(key);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="column-chooser" ref={box}>
      <button
        type="button"
        className={open ? "active" : undefined}
        aria-haspopup="true"
        aria-expanded={open}
        data-testid="column-chooser"
        title={t("columnChooser.hint")}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="columns" size={16} />
        <span className="column-chooser-label">{t("columnChooser.button")}</span>
      </button>
      {open && (
        <div className="column-chooser-menu card" role="group" aria-label={t("columnChooser.button")}>
          {columns
            .filter((c) => !c.fixed)
            .map((c) => (
              <label key={c.key} className="column-chooser-item">
                <input type="checkbox" style={{ width: "auto" }} checked={isShown(c.key)} onChange={(e) => onToggle(c.key, e.target.checked)} />
                <span>{c.label}</span>
              </label>
            ))}
          {onReset && (
            <button type="button" className="small ghost" onClick={onReset}>
              {resetLabel ?? t("columnChooser.reset")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
