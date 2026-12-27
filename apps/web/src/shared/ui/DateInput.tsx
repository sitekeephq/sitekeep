import { useEffect, useRef, useState, type CSSProperties, type InputHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { dateText, parseDateText } from "../lib/date-input";

/**
 * A date field that shows and reads the date in the interface language's format ("05/01/2026" in
 * English, "05.01.2026" in Turkish), whatever the browser's or the operating system's locale; the
 * calendar button opens the browser's own date picker. The value is "YYYY-MM-DD" or "" as with
 * `<input type="date">`; `onChange` is called with a complete date or "" when the field is cleared,
 * not while a date is half typed. Props other than `style` and `className` go to the text field.
 */
export function DateInput({
  value,
  onChange,
  min,
  max,
  disabled,
  style,
  className,
  ...rest
}: {
  value: string | null | undefined;
  onChange(value: string): void;
  min?: string;
  max?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max">) {
  const { t, i18n } = useTranslation("common");
  const [text, setText] = useState(() => dateText(value));
  const picker = useRef<HTMLInputElement>(null);
  // A new value from outside (reset, another row) or a language change replaces the text; the user's own typing does not.
  useEffect(() => {
    if (parseDateText(text) !== (value ?? "")) setText(dateText(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, i18n.language]);
  const invalid = parseDateText(text) === null;
  const wrap: CSSProperties = { position: "relative", display: "inline-flex", alignItems: "stretch", gap: 4, maxWidth: "100%", ...style };
  return (
    <span className={["date-input", className].filter(Boolean).join(" ")} style={wrap}>
      <input
        {...rest}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        disabled={disabled}
        placeholder={rest.placeholder ?? t("dateInput.placeholder")}
        aria-invalid={invalid || undefined}
        value={text}
        style={{ flex: "1 1 auto", minWidth: 0, width: "11ch" }}
        onChange={(e) => {
          setText(e.target.value);
          const v = parseDateText(e.target.value);
          if (v !== null && v !== (value ?? "")) onChange(v);
        }}
        onBlur={(e) => {
          if (parseDateText(text) === null) setText(dateText(value));
          rest.onBlur?.(e);
        }}
      />
      <button
        type="button"
        className="date-input-picker"
        disabled={disabled}
        title={t("dateInput.pick")}
        aria-label={t("dateInput.pick")}
        style={{ flex: "0 0 auto", padding: "0 8px" }}
        onClick={() => {
          const el = picker.current;
          if (!el) return;
          try {
            el.showPicker();
          } catch {
            el.focus();
          }
        }}
      >
        📅
      </button>
      <input
        ref={picker}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        min={min}
        max={max}
        value={value ?? ""}
        onChange={(e) => {
          setText(dateText(e.target.value));
          onChange(e.target.value);
        }}
        style={{ position: "absolute", left: 0, bottom: 0, width: "100%", height: 0, padding: 0, border: 0, opacity: 0, pointerEvents: "none" }}
      />
    </span>
  );
}
