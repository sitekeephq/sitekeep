const isApple = () => /Mac|iPhone|iPad/i.test(typeof navigator === "undefined" ? "" : `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`);

/** The shortcut that opens "Projeye soru sor", written the way this platform's keyboard names its key. */
export function askShortcutLabel(): string {
  return isApple() ? "⌘J" : "Ctrl+J";
}

/** The shortcut that opens the project search. */
export function searchShortcutLabel(): string {
  return isApple() ? "⌘K" : "Ctrl+K";
}
