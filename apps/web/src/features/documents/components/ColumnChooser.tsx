import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../shared/ui/Icon";

export interface ChooserColumn {
  key: string;
  label: string;
}

/** "Sütunlar": a small popover with a checkbox per optional column of the document list, plus "reset". */
export function ColumnChooser({
  columns,
  shown,
  onToggle,
  onReset,
}: {
  columns: ChooserColumn[];
  shown(key: string): boolean;
  onToggle(key: string): void;
  onReset(): void;
}) {
  const { t } = useTranslation("documents");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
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
        title={t("columnsChooser.hint")}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="columns" size={16} />
        <span className="column-chooser-label">{t("columnsChooser.button")}</span>
      </button>
      {open && (
        <div className="column-chooser-menu card" role="group" aria-label={t("columnsChooser.button")}>
          {columns.map((c) => (
            <label key={c.key} className="column-chooser-item">
              <input type="checkbox" style={{ width: "auto" }} checked={shown(c.key)} onChange={() => onToggle(c.key)} />
              <span>{c.label}</span>
            </label>
          ))}
          <button type="button" className="small ghost" onClick={onReset}>
            {t("columnsChooser.reset")}
          </button>
        </div>
      )}
    </div>
  );
}
