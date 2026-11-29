import { useState } from "react";
import { useTranslation } from "react-i18next";
import "./field-label.css";

/**
 * A field's label with a short explanation behind a "?" (#207 §8 "Alan açıklamaları ipucu olarak"):
 * the browser tooltip on hover, the text under the label on a tap or Enter (phones have no hover).
 * The hint sits beside the label, not in it, so the field's accessible name stays the label text;
 * pass `describedBy` to the field as aria-describedby so screen readers read the hint too.
 */
export function FieldLabel({ htmlFor, text, hint }: { htmlFor: string; text: string; hint: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="field-label">
        <label htmlFor={htmlFor}>{text}</label>
        <button
          type="button"
          className="field-hint"
          title={hint}
          // Not the field's name: a test or a screen reader looking for "Öncelik" finds the field, not this.
          aria-label={t("fieldHint.label")}
          aria-describedby={hintId(htmlFor)}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          ?
        </button>
      </div>
      <p id={hintId(htmlFor)} className={open ? "field-hint-text" : "field-hint-text visually-hidden"}>
        {hint}
      </p>
    </>
  );
}

/** The id of a field's hint, for its aria-describedby. */
export function hintId(htmlFor: string): string {
  return `${htmlFor}-hint`;
}
