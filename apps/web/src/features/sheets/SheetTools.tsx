/**
 * Sheets (#207 P2): the check after reading (numbers and names of new sheets confirmed before they
 * are listed), the bulk PDF merge of chosen sheets and the comparison of two sets or issues.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { PendingSheetGroupDto, SheetMergeDto, SheetSetCompareDto, SheetSetSummaryDto } from "@sitekeep/shared";
import { Dialog } from "../../shared/ui/Dialog";
import { LoadingIndicator } from "../../shared/ui/LoadingIndicator";
import { sheetsApi } from "./api";

type Edit = { number: string; shortNumber: string; title: string };

/** "n paftanın kontrolü bekleniyor": opens the check; nothing when no page waits. */
export function PendingSheetsBanner({ pid, version, onConfirmed }: { pid: string; version: number; onConfirmed(): void }) {
  const { t } = useTranslation("sheets");
  const [data, setData] = useState<{ groups: PendingSheetGroupDto[]; total: number } | null>(null);
  const [open, setOpen] = useState<PendingSheetGroupDto[] | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    sheetsApi.pending(pid).then(
      (d) => alive && setData(d),
      () => alive && setData(null),
    );
    return () => {
      alive = false;
    };
  }, [pid, version, tick]);

  return (
    <>
      {!!data?.total && (
        <div className="card sheets-pending row wrap" role="status" data-testid="sheets-pending">
          <strong>{t("check.banner", { count: data.total })}</strong>
          <span className="muted small">{t("check.bannerHint")}</span>
          <span className="spacer" />
          <button type="button" className="primary" onClick={() => setOpen(data.groups)} data-testid="sheets-pending-open">
            {t("check.open")}
          </button>
        </div>
      )}
      {/* The groups as they were when the check was opened: the dialog stays while the list reloads. */}
      {open && (
        <CheckDialog
          pid={pid}
          groups={open}
          onClose={() => setOpen(null)}
          onDone={() => {
            setTick((x) => x + 1);
            onConfirmed();
          }}
        />
      )}
    </>
  );
}

function CheckDialog({ pid, groups, onClose, onDone }: { pid: string; groups: PendingSheetGroupDto[]; onClose(): void; onDone(): void }) {
  const { t } = useTranslation(["sheets", "common"]);
  const [edits, setEdits] = useState<Record<string, Edit>>(() =>
    Object.fromEntries(groups.flatMap((g) => g.sheets.map((s) => [s.id, { number: s.number, shortNumber: s.shortNumber, title: s.title ?? "" }]))),
  );
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function confirmGroup(g: PendingSheetGroupDto) {
    setBusy(g.versionId);
    setError(null);
    try {
      await sheetsApi.confirm(
        pid,
        g.sheets.map((s) => {
          const e = edits[s.id]!;
          return {
            id: s.id,
            ...(e.number.trim() && e.number.trim() !== s.number ? { number: e.number.trim() } : {}),
            ...(e.title.trim() !== (s.title ?? "") ? { title: e.title.trim() || null } : {}),
            ...(e.shortNumber.trim() !== s.shortNumber ? { shortNumber: e.shortNumber.trim() || null } : {}),
          };
        }),
      );
      setDone((d) => new Set([...d, g.versionId]));
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const left = groups.filter((g) => !done.has(g.versionId));
  return (
    <Dialog title={t("check.title")} onClose={onClose} wide>
      <p className="muted small">{t("check.hint")}</p>
      {error && <div className="error">{error}</div>}
      {!left.length && <p className="success">{t("check.allDone")}</p>}
      {left.map((g) => (
        <section key={g.versionId} className="stack sheets-check-group" data-testid="sheets-check-group">
          <div className="row wrap">
            <strong>
              {g.fileName} <span className="badge">V{g.version}</span>
            </strong>
            <span className="muted small">{g.folderPath}</span>
          </div>
          <div className="table-scroll">
            <table className="phone-cards">
              <thead>
                <tr>
                  <th style={{ width: 60 }}>{t("check.page")}</th>
                  <th>{t("check.number")}</th>
                  <th style={{ width: 120 }}>{t("check.shortNumber")}</th>
                  <th>{t("check.name")}</th>
                </tr>
              </thead>
              <tbody>
                {g.sheets.map((s) => {
                  const e = edits[s.id]!;
                  const set = (patch: Partial<Edit>) => setEdits((all) => ({ ...all, [s.id]: { ...e, ...patch } }));
                  return (
                    <tr key={s.id}>
                      <td data-label={t("check.page")}>{s.page}</td>
                      <td data-label={t("check.number")}>
                        <input value={e.number} disabled={!g.canEdit} maxLength={120} aria-label={t("check.numberOf", { page: s.page })} onChange={(x) => set({ number: x.target.value })} />
                      </td>
                      <td data-label={t("check.shortNumber")}>
                        <input value={e.shortNumber} disabled={!g.canEdit} maxLength={40} aria-label={t("check.shortNumberOf", { page: s.page })} onChange={(x) => set({ shortNumber: x.target.value })} />
                      </td>
                      <td data-label={t("check.name")}>
                        <input value={e.title} disabled={!g.canEdit} maxLength={300} aria-label={t("check.nameOf", { page: s.page })} onChange={(x) => set({ title: x.target.value })} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {g.canEdit ? (
            <div className="row">
              <button
                type="button"
                className="primary"
                disabled={busy === g.versionId || g.sheets.some((s) => !edits[s.id]!.number.trim())}
                onClick={() => void confirmGroup(g)}
                data-testid="sheets-check-confirm"
              >
                {t("check.confirm", { count: g.sheets.length })}
              </button>
            </div>
          ) : (
            <p className="muted small">{t("check.noRight")}</p>
          )}
        </section>
      ))}
      <div className="row">
        <span className="spacer" />
        <button type="button" onClick={onClose}>
          {t("common:actions.close")}
        </button>
      </div>
    </Dialog>
  );
}

/** Starts a merge of the chosen sheets and follows it until the PDF can be downloaded. */
export function MergeButton({ pid, sheetIds, disabled }: { pid: string; sheetIds: string[]; disabled?: boolean }) {
  const { t } = useTranslation("sheets");
  const [merge, setMerge] = useState<SheetMergeDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!merge || merge.status === "ready" || merge.status === "failed") return;
    const timer = setTimeout(() => {
      sheetsApi.mergeStatus(pid, merge.id).then(setMerge, (e: Error) => setError(e.message));
    }, 1500);
    return () => clearTimeout(timer);
  }, [pid, merge]);

  async function start() {
    setError(null);
    setMerge(null);
    try {
      setMerge(await sheetsApi.merge(pid, sheetIds));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <span className="row" style={{ gap: 6 }} data-testid="sheets-merge">
      <button type="button" onClick={() => void start()} disabled={disabled || (!!merge && merge.status !== "ready" && merge.status !== "failed")}>
        {t("merge.action")}
      </button>
      {merge && (merge.status === "pending" || merge.status === "processing") && <span className="muted small">{t("merge.working", { count: merge.pageCount })}</span>}
      {merge?.status === "ready" && (
        <a className="btn primary" href={sheetsApi.mergeDownloadUrl(pid, merge.id)} download data-testid="sheets-merge-download">
          {t("merge.download", { count: merge.pageCount })}
        </a>
      )}
      {merge?.status === "failed" && <span className="error small">{t("merge.failed", { error: merge.error ?? "" })}</span>}
      {error && <span className="error small">{error}</span>}
    </span>
  );
}

/** Options for one side: each set as it is now, and each of its published issues. */
function sideOptions(sets: SheetSetSummaryDto[], t: (k: string, o?: Record<string, unknown>) => string) {
  const out: { value: string; label: string }[] = [];
  for (const s of sets) {
    out.push({ value: s.id, label: t("compare.current", { name: s.name }) });
    for (let i = s.issue ?? 0; i >= 1; i--) out.push({ value: `${s.id}:${i}`, label: t("compare.issue", { name: s.name, no: String(i).padStart(2, "0") }) });
  }
  return out;
}

export function CompareSetsDialog({ pid, sets, onClose }: { pid: string; sets: SheetSetSummaryDto[]; onClose(): void }) {
  const { t } = useTranslation(["sheets", "common"]);
  const options = sideOptions(sets, t as never);
  const [a, setA] = useState(options[1]?.value ?? options[0]?.value ?? "");
  const [b, setB] = useState(options[0]?.value ?? "");
  const [result, setResult] = useState<SheetSetCompareDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [onlyChanges, setOnlyChanges] = useState(true);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await sheetsApi.compareSets(pid, a, b));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const rows = result?.rows.filter((r) => !onlyChanges || r.change !== "same") ?? [];
  return (
    <Dialog title={t("compare.title")} onClose={onClose} wide>
      <div className="row wrap" style={{ gap: 8 }}>
        <label className="stack" style={{ gap: 2 }}>
          <span className="small muted">{t("compare.from")}</span>
          <select value={a} onChange={(e) => setA(e.target.value)} data-testid="sheets-compare-a">
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="stack" style={{ gap: 2 }}>
          <span className="small muted">{t("compare.to")}</span>
          <select value={b} onChange={(e) => setB(e.target.value)} data-testid="sheets-compare-b">
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="primary" onClick={() => void run()} disabled={busy || !a || !b} data-testid="sheets-compare-run">
          {t("compare.run")}
        </button>
      </div>
      {error && <div className="error">{error}</div>}
      {busy && <LoadingIndicator />}
      {result && (
        <div className="stack" data-testid="sheets-compare-result">
          <div className="row wrap" style={{ gap: 6 }}>
            {(["added", "removed", "changed", "same"] as const).map((c) => (
              <span key={c} className={`badge ${c === "added" ? "ok" : c === "removed" ? "danger" : c === "changed" ? "warn" : ""}`}>
                {t(`compare.change.${c}`)}: {result.counts[c]}
              </span>
            ))}
            <span className="spacer" />
            <label className="check small">
              <input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} /> {t("compare.onlyChanges")}
            </label>
          </div>
          {!rows.length && <p className="muted">{t("compare.none")}</p>}
          {!!rows.length && (
            <div className="table-scroll">
              <table className="phone-cards">
                <thead>
                  <tr>
                    <th>{t("columns.number")}</th>
                    <th>{t("compare.changeColumn")}</th>
                    <th>{result.a.name}</th>
                    <th>{result.b.name}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} data-change={r.change}>
                      <td className="pc-title">
                        <strong>{r.number}</strong>
                      </td>
                      <td data-label={t("compare.changeColumn")}>
                        <span className={`badge ${r.change === "added" ? "ok" : r.change === "removed" ? "danger" : r.change === "changed" ? "warn" : ""}`}>{t(`compare.change.${r.change}`)}</span>
                      </td>
                      <td data-label={result.a.name}>{r.a ? `V${r.a.version}${r.a.revision ? ` · ${r.a.revision}` : ""}` : "—"}</td>
                      <td data-label={result.b.name}>{r.b ? `V${r.b.version}${r.b.revision ? ` · ${r.b.revision}` : ""}` : "—"}</td>
                      <td className="pc-actions">
                        {r.change === "changed" && r.a && r.b && r.a.versionId !== r.b.versionId && (
                          <Link to={`/projects/${pid}/compare?from=${r.a.versionId}&to=${r.b.versionId}`}>{t("compare.open")}</Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
