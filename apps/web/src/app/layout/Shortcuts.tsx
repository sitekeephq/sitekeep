/**
 * Keyboard shortcuts of the whole app (#207 §4, §9): `?` lists them, `N` starts a new record on the page,
 * `G` then a letter moves between the project pages. Ctrl+K (project search), Ctrl+J (ask) and `/`
 * (top-bar search) live where their panels are; they are listed here too.
 * A key typed into a field never triggers a shortcut, and none fires while a dialog is open.
 */
import { useEffect, useRef, useState } from "react";
import { useMatch, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ParseKeys } from "i18next";
import { Dialog } from "../../shared/ui/Dialog";
import { askShortcutLabel, searchShortcutLabel } from "../../shared/lib/shortcut";

/** Opens the list from elsewhere (account menu, help panel). */
export const SHORTCUTS_EVENT = "sitekeep:shortcuts";

export function openShortcuts() {
  window.dispatchEvent(new Event(SHORTCUTS_EVENT));
}

/** `G` then this letter: the project page. */
export const GO_KEYS: { key: string; to: string; labelKey: ParseKeys<"shell"> }[] = [
  { key: "b", to: "today", labelKey: "shortcuts.go.today" },
  { key: "i", to: "works", labelKey: "shortcuts.go.works" },
  { key: "d", to: "files", labelKey: "shortcuts.go.files" },
  { key: "s", to: "issues", labelKey: "shortcuts.go.issues" },
  { key: "m", to: "viewer", labelKey: "shortcuts.go.viewer" },
  { key: "r", to: "reports", labelKey: "shortcuts.go.reports" },
];

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true'], .cm-editor");
}

function dialogOpen(): boolean {
  return !!document.querySelector(".overlay, [role=dialog][aria-modal=true], .page-tour-bubble, .tour");
}

function shown(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && !(el as HTMLButtonElement).disabled;
}

/**
 * The page's "new" button: one marked `data-shortcut="new"`, else the page's main "+ …" button (a primary
 * button whose text starts with "+", such as a module's "+ Yeni Form").
 */
export function newRecordButton(root: ParentNode = document): HTMLElement | null {
  const marked = [...root.querySelectorAll<HTMLElement>('[data-shortcut="new"]')].find(shown);
  if (marked) return marked;
  const scope = root.querySelector(".project-outlet, .main") ?? root;
  return [...scope.querySelectorAll<HTMLElement>("button.primary")].find((b) => /^\s*\+/.test(b.textContent ?? "") && shown(b)) ?? null;
}

export function ShortcutsHost() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const match = useMatch("/projects/:pid/*");
  const pid = match?.params.pid;
  const goPending = useRef(0);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(SHORTCUTS_EVENT, onOpen);
    return () => window.removeEventListener(SHORTCUTS_EVENT, onOpen);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      if (e.key === "?") {
        e.preventDefault();
        setOpen((o) => !o);
        return;
      }
      if (dialogOpen()) return;
      const key = e.key.toLowerCase();
      if (goPending.current && Date.now() - goPending.current < 1500) {
        goPending.current = 0;
        const go = GO_KEYS.find((g) => g.key === key);
        if (go && pid) {
          e.preventDefault();
          navigate(`/projects/${pid}/${go.to}`);
        }
        return;
      }
      if (key === "g" && !e.shiftKey && pid) {
        goPending.current = Date.now();
        return;
      }
      if (key === "n" && !e.shiftKey) {
        const button = newRecordButton();
        if (!button) return;
        e.preventDefault();
        button.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, pid]);

  return open ? <ShortcutsDialog inProject={!!pid} onClose={() => setOpen(false)} /> : null;
}

function ShortcutsDialog({ inProject, onClose }: { inProject: boolean; onClose(): void }) {
  const { t } = useTranslation("shell");
  const rows: { keys: string[]; label: string }[] = [
    { keys: ["?"], label: t("shortcuts.list") },
    { keys: ["N"], label: t("shortcuts.new") },
    { keys: ["/"], label: t("shortcuts.topSearch") },
    ...(inProject
      ? [
          { keys: [searchShortcutLabel()], label: t("shortcuts.projectSearch") },
          { keys: [askShortcutLabel()], label: t("shortcuts.ask") },
          ...GO_KEYS.map((g) => ({ keys: ["G", g.key.toLocaleUpperCase("en")], label: t(g.labelKey) })),
        ]
      : []),
    { keys: ["Esc"], label: t("shortcuts.escape") },
    { keys: ["Tab"], label: t("shortcuts.tab") },
  ];
  return (
    <Dialog title={t("shortcuts.title")} onClose={onClose}>
      <table className="shortcuts-table" data-testid="shortcuts-list">
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td>
                {r.keys.map((k, i) => (
                  <span key={k}>
                    {i > 0 && <span className="muted"> {t("shortcuts.then")} </span>}
                    <kbd>{k}</kbd>
                  </span>
                ))}
              </td>
              <td>{r.label}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">{t("shortcuts.note")}</p>
    </Dialog>
  );
}
