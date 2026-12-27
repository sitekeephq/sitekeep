import { useTranslation } from "react-i18next";

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * First day of each range offered: last 7 days, this month, this year (local calendar days). The end stays
 * open: the server reads days in its reporting time zone, so "until today" of a browser west of it would
 * leave out files uploaded after midnight there.
 */
export function datePresetStarts(now = new Date()): Record<"week" | "month" | "year", string> {
  const week = new Date(now);
  week.setDate(week.getDate() - 6);
  return {
    week: day(week),
    month: day(new Date(now.getFullYear(), now.getMonth(), 1)),
    year: day(new Date(now.getFullYear(), 0, 1)),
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
  const starts = datePresetStarts();
  return (
    <div className="seg wrap" data-testid={testId}>
      {(["week", "month", "year"] as const).map((k) => {
        const start = starts[k];
        const active = from === start && !to;
        return (
          <button key={k} type="button" className={active ? "active small" : "small"} aria-pressed={active} onClick={() => (active ? onPick(undefined, undefined) : onPick(start, undefined))}>
            {t(`searchPanel.filters.preset_${k}`)}
          </button>
        );
      })}
    </div>
  );
}
