import { useState } from "react";
import { useTranslation } from "react-i18next";
import { setThemeChoice, THEME_CHOICES, themeChoice, type ThemeChoice } from "../../shared/lib/theme";

/** "Görünüm" in the account menu (#207 §9): Sistem / Açık / Koyu, applied at once and kept in this browser. */
export function ThemeMenuItems() {
  const { t } = useTranslation("shell");
  const [choice, setChoice] = useState<ThemeChoice>(themeChoice);
  return (
    <div className="menu-theme" role="group" aria-label={t("theme.title")}>
      <div className="menu-heading">{t("theme.title")}</div>
      <div className="menu-theme-options">
        {THEME_CHOICES.map((c) => (
          <button
            key={c}
            type="button"
            role="menuitemradio"
            aria-checked={c === choice}
            className={c === choice ? "selected" : undefined}
            data-testid={`theme-${c}`}
            onClick={() => {
              setThemeChoice(c);
              setChoice(c);
            }}
          >
            {t(`theme.${c}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
