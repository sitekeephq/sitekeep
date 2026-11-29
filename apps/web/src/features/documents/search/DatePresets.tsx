import { useTranslation } from "react-i18next";

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The ranges offered: last 7 days, this month, this year (local calendar days, open end). */
export function datePresetRanges(now = new Date()): Record<"week" | "month" | "year", [string, string]> {
  const week = new Date(now);
  week.setDate(week.getDate() - 6);
  return {
    week: [day(week), day(now)],
    month: [day(new Date(now.getFullYear(), now.getMonth(), 1)), day(now)],
    year: [day(new Date(now.getFullYear(), 0, 1)), day(now)],
  };
}

/** "Son 7 gün", "Bu ay", "Bu yıl" above a date range (#191 filters 11); a second click clears it. */
export function DatePresets({
  from,
  to,
  onPick,
  testId,
}: {
  from?: string;
  to?: string;
  onPick(from: string | undefined, to: string | undefined): void;
  testId?: string;
}) {
  const { t } = useTranslation("documents");
  const ranges = datePresetRanges();
  return (
    <div className="seg wrap" data-testid={testId}>
      {(["week", "month", "year"] as const).map((k) => {
        const [f, tt] = ranges[k];
        const active = from === f && to === tt;
        return (
          <button key={k} type="button" className={active ? "active small" : "small"} aria-pressed={active} onClick={() => (active ? onPick(undefined, undefined) : onPick(f, tt))}>
            {t(`searchPanel.filters.preset_${k}`)}
          </button>
        );
      })}
    </div>
  );
}
