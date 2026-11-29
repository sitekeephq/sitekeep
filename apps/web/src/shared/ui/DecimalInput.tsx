import { useEffect, useState, type InputHTMLAttributes } from "react";
import { decimalText, parseDecimal } from "../lib/decimal";

/**
 * A number field that takes "," or "." as the decimal separator (#307) and shows the value with the
 * interface language's separator. A browser `type="number"` field follows the browser's locale, not
 * the interface language, and drops a comma in an English browser. `onChange` gets null when empty
 * or not a number yet.
 */
export function DecimalInput({
  value,
  onChange,
  ...rest
}: { value: number | null | undefined; onChange(value: number | null): void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type">) {
  const [text, setText] = useState(() => decimalText(value));
  // A new value from outside (reset, another row) replaces the text; the user's own typing does not.
  useEffect(() => {
    if (parseDecimal(text) !== (value ?? null)) setText(decimalText(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      {...rest}
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseDecimal(e.target.value));
      }}
    />
  );
}
