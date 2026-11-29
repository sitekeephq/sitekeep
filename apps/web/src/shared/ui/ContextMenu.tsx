import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

export interface ContextMenuItem {
  key: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  /** A line is drawn above the item. */
  separator?: boolean;
}

/**
 * A small menu at a point on the screen (right-click) or under a button (row "⋮"). Fixed to the viewport and
 * kept inside it; closes on a choice, a click outside, Escape, scroll or resize. Arrow keys move, Enter picks.
 */
export function ContextMenu({
  x,
  y,
  items,
  label,
  onSelect,
  onClose,
}: {
  x: number;
  y: number;
  items: ContextMenuItem[];
  label: string;
  onSelect(key: string): void;
  onClose(): void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ position: "fixed", top: y, left: x, visibility: "hidden" });

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const left = Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8));
    setPos({ position: "fixed", top, left });
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [x, y]);

  useEffect(() => {
    const outside = (e: Event) => {
      if (!list.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      if (!buttons.length) return;
      e.preventDefault();
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === "ArrowDown" ? (at + 1) % buttons.length : (at - 1 + buttons.length) % buttons.length;
      buttons[next].focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("contextmenu", outside, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", onClose, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("contextmenu", outside, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [onClose]);

  return (
    <ul ref={list} className="more-menu-list context-menu" role="menu" aria-label={label} style={pos}>
      {items.map((it) => (
        <li key={it.key} role="none" className={it.separator ? "context-menu-sep" : undefined}>
          <button
            type="button"
            role="menuitem"
            disabled={it.disabled}
            className={it.danger ? "danger" : undefined}
            onClick={() => {
              onClose();
              onSelect(it.key);
            }}
          >
            <span className="more-menu-label">{it.label}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
