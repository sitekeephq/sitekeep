import { useEffect, useRef } from "react";

/**
 * Esc closes a side panel or drawer (#207 §9 "Esc her pencereyi kapatmalı"). A dialog, menu or tour
 * open above it gets the key first: the panel stays while one of those is on the screen.
 */
export function useEscape(onClose: () => void, enabled = true) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".overlay, .context-menu, .page-tour-bubble, .tour, .menu[role=menu], .menu[role=listbox]")) return;
      close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
