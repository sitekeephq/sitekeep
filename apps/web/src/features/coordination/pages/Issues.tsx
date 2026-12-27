import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { seededText, type IssueDto, type IssuePriority, type IssueStatus } from "@sitekeep/shared";
import { api, formatDate, formatDay } from "../../../shared/api/api";
import { isQueuedOffline } from "../../../offline/queue";
import { useAuth } from "../../../app/context/auth";
import { IssueForms, IssueLinks } from "../components/IssueLinks";
import { LocationLinkField } from "../../../shared/ui/LocationSelect";
import { useLoad, useProject, useRevealOnNarrow } from "../../../app/context/project";
import { ReportShortcut } from "../../documents/components/ReportShortcut";
import { useEmbedded } from "../../../app/context/embedded";
import { RecordCards, usePhoneWidth } from "../../../shared/ui/RecordCards";
import { MoreMenu } from "../../../shared/ui/MoreMenu";
import { dueOf } from "../../works/record-cards";
import { BcfExportDialog, BcfImportDialog } from "../components/BcfDialogs";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";
import { reportBuilderUrl } from "../../documents/components/ReportShortcut";
import { useLabel } from "../../../i18n";
import { NewIssueDialog } from "../components/NewIssueDialog";
import { useAsk } from "../../../shared/ui/Ask";
import { showToast } from "../../../shared/ui/Toast";
import { EmptyState, type EmptyAction } from "../../../shared/ui/EmptyState";
import { ContextMenu, type ContextMenuItem } from "../../../shared/ui/ContextMenu";
import { Icon } from "../../../shared/ui/Icon";
import { FilterBar, type FilterChip } from "../../../shared/ui/FilterBar";
import { ColumnChooser, useColumnPrefs, type ColumnDef } from "../../../shared/ui/ColumnChooser";
import { BulkEditIssuesDialog } from "../components/BulkEditIssuesDialog";
import { issueNextParty, issueNextPartyId, issueResponsible } from "../issue-assignee";
import { AssignedParty, CustomFieldInputs, IssuePhotos, WatcherPicker, shrinkImage } from "../components/IssueFields";
import { DateInput } from "../../../shared/ui/DateInput";

const PRIORITIES: IssuePriority[] = ["low", "normal", "high", "critical"];
const STATUSES: IssueStatus[] = ["open", "in_progress", "in_review", "closed"];
const STATUS_CLASS: Record<IssueStatus, string> = { open: "danger", in_progress: "warn", in_review: "info", closed: "ok" };

export function IssuesPage() {
  const { t, i18n } = useTranslation(["coordination", "common"]);
  // Built-in issue types are stored in Turkish; shown in the reader's language (#289).
  const typeText = (type: string | null | undefined) => (type ? seededText(type, i18n.language) : type);
  const label = useLabel();
  const project = useProject();
  const { iid } = useParams();
  const navigate = useNavigate();
  const embedded = useEmbedded();
  const phone = usePhoneWidth();
  const { user } = useAuth();
  const { confirm } = useAsk();
  // The status filter lives in the URL (?durum=…), so the İşler hub can save it as a view.
  const [search, setSearch] = useSearchParams();
  const status = search.get("durum") ?? "";
  const setStatus = (v: string) =>
    setSearch(
      (p) => {
        if (v) p.set("durum", v);
        else p.delete("durum");
        p.delete("gorunum");
        return p;
      },
      { replace: true },
    );
  // Search and the party filters live in the URL too (?q=, ?taraf=, ?sorumlu=).
  const q = search.get("q") ?? "";
  const party = search.get("taraf") ?? "";
  const responsibleFilter = search.get("sorumlu") ?? "";
  const setParam = (key: string, v: string) =>
    setSearch(
      (p) => {
        if (v) p.set(key, v);
        else p.delete(key);
        p.delete("gorunum");
        return p;
      },
      { replace: true },
    );
  const suffix = search.toString() ? `?${search.toString()}` : "";
  const { data: issues, error, reload } = useLoad(
    () => api.issues(project.id, status || undefined),
    [project.id, status, embedded?.refreshKey],
  );
  // Issues made offline appear once the queue has sent them (offline/queue.ts).
  useEffect(() => {
    window.addEventListener("sitekeep:offline-synced", reload);
    return () => window.removeEventListener("sitekeep:offline-synced", reload);
  }, [reload]);
  const { data: members } = useLoad(() => api.members(project.id), [project.id]);
  const { data: companies } = useLoad(() => api.projectCompanies(project.id).catch(() => []), [project.id]);
  const names = new Map(members?.map((m) => [m.userId, m.name]));
  const who = { members, companies };
  const columns: ColumnDef[] = [
    { key: "number", label: t("issues.columns.number"), fixed: true },
    { key: "title", label: t("issues.columns.title"), fixed: true },
    { key: "type", label: t("issues.columns.type") },
    { key: "status", label: t("issues.columns.status") },
    { key: "priority", label: t("issues.columns.priority") },
    { key: "nextParty", label: t("issues.columns.nextParty") },
    { key: "responsible", label: t("issues.columns.responsible") },
    { key: "due", label: t("issues.columns.due") },
    { key: "updated", label: t("issues.columns.updated") },
  ];
  const cols = useColumnPrefs(`cde.issues.columns.${project.id}`, columns, ["status", "priority", "nextParty", "responsible", "due", "updated"]);
  const [bulk, setBulk] = useState(false);
  // Deleted issues wait for the undo window before the server deletes them (#207 §5).
  const [deleting, setDeleting] = useState<Set<string>>(new Set());
  // Search and party filters apply to the loaded list (the status filter is the server's).
  const shownIssues = useMemo(() => {
    const needle = q.trim().toLocaleLowerCase();
    return (issues ?? []).filter((i) => {
      if (deleting.has(i.id)) return false;
      if (party && issueNextPartyId(i, { members, companies }) !== party) return false;
      if (responsibleFilter && i.assigneeUserId !== responsibleFilter) return false;
      if (!needle) return true;
      const hay = [`#${i.number}`, String(i.number), i.title, i.type ?? "", typeText(i.type) ?? "", i.description ?? "", issueNextParty(i, { members, companies }), issueResponsible(i, { members, companies })];
      return hay.some((h) => h.toLocaleLowerCase().includes(needle));
    });
  }, [issues, q, party, responsibleFilter, members, companies, deleting]);
  const partyOptions = [...new Map((companies ?? []).map((c) => [c.id, c.name])).entries()];
  const chips: FilterChip[] = [
    ...(q ? [{ key: "q", label: `“${q}”`, clear: () => setParam("q", "") }] : []),
    ...(status ? [{ key: "status", label: t("issues.filters.chipStatus", { name: label("issueStatus", status as IssueStatus) }), clear: () => setStatus("") }] : []),
    ...(party ? [{ key: "party", label: t("issues.filters.chipNextParty", { name: companies?.find((c) => c.id === party)?.name ?? "?" }), clear: () => setParam("taraf", "") }] : []),
    ...(responsibleFilter ? [{ key: "resp", label: t("issues.filters.chipResponsible", { name: names.get(responsibleFilter) ?? "?" }), clear: () => setParam("sorumlu", "") }] : []),
  ];
  // BCF: selected rows (export), dialogs.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bcf, setBcf] = useState<"export" | "import" | null>(null);
  const [creating, setCreating] = useState(false);
  // "Fotoğraftan Sorun" (#207 §7): the camera opens at once; the photo is in the new issue.
  const [photoForNew, setPhotoForNew] = useState<string[] | undefined>(undefined);
  const cameraInput = useRef<HTMLInputElement>(null);
  const visible = new Set(shownIssues.map((i) => i.id));
  const pickedIds = [...picked].filter((id) => visible.has(id));
  // Export: the picked rows (up to 200 ids in the URL), else the current filters, which the server applies.
  const exportOpts = {
    format: "xlsx" as const,
    ids: pickedIds.length && pickedIds.length <= 200 ? pickedIds : undefined,
    status: status || undefined,
    q: q || undefined,
    party: party || undefined,
    responsible: responsibleFilter || undefined,
  };
  const issuesOn = project.modules?.issues !== false;
  const clearFilters = () => setSearch((p) => { for (const k of ["q", "durum", "taraf", "sorumlu", "gorunum"]) p.delete(k); return p; }, { replace: true });
  // Empty list: what to do next (#207 §2).
  const filtered = !!(issues?.length || status || q || party || responsibleFilter);
  const emptyText = issues ? t(filtered ? "issues.noMatch" : "issues.empty") : null;
  const emptyActions: EmptyAction[] = !issues
    ? []
    : filtered
      ? [{ label: t("issues.emptyActions.clearFilters"), onClick: clearFilters }]
      : issuesOn
        ? [{ label: t("issues.emptyActions.first"), onClick: () => setCreating(true), primary: true, testId: "empty-new-issue" }]
        : [];
  /** Hidden at once, deleted by the server when the "Geri al" note is gone (#207 §5). */
  function deleteLater(issue: IssueDto) {
    const forget = () =>
      setDeleting((d) => {
        const n = new Set(d);
        n.delete(issue.id);
        return n;
      });
    setDeleting((d) => new Set(d).add(issue.id));
    if (iid === issue.id) navigate(`/projects/${project.id}/issues${suffix}`);
    showToast({
      message: t("issue.deleted", { number: issue.number }),
      undo: forget,
      onExpire: () =>
        void api.deleteIssue(project.id, issue.id).then(
          () => {
            forget();
            reload();
          },
          (e) => {
            forget();
            showToast({ message: (e as Error).message, tone: "error" });
          },
        ),
    });
  }

  // Right-click on a row (#207 §4): open, copy link, change status, select, delete.
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; issue: IssueDto } | null>(null);
  const canDeleteIssue = (i: IssueDto) => project.isProjectAdmin || i.createdBy === user?.id;
  const canEditIssue = (i: IssueDto) => project.isProjectAdmin || i.createdBy === user?.id || i.assigneeUserId === user?.id;
  function rowMenuItems(i: IssueDto): ContextMenuItem[] {
    const items: ContextMenuItem[] = [
      { key: "open", label: t("common:actions.open") },
      { key: "copy", label: t("issues.rowMenu.copyLink") },
      { key: "pick", label: picked.has(i.id) ? t("issues.rowMenu.unselect") : t("issues.rowMenu.select") },
    ];
    if (canEditIssue(i))
      STATUSES.filter((s) => s !== i.status).forEach((s, n) =>
        items.push({ key: `status:${s}`, label: t("issues.rowMenu.status", { status: label("issueStatus", s) }), separator: n === 0 }),
      );
    if (canDeleteIssue(i)) items.push({ key: "delete", label: t("common:actions.delete"), danger: true, separator: true });
    return items;
  }
  async function onRowMenu(key: string, i: IssueDto) {
    const href = `/projects/${project.id}/issues/${i.id}`;
    if (key === "open") navigate(`${href}${suffix}`);
    else if (key === "copy") {
      await navigator.clipboard?.writeText(`${window.location.origin}${href}`).then(
        () => showToast({ message: t("issues.rowMenu.copied") }),
        () => undefined,
      );
    } else if (key === "pick") togglePick(i.id, !picked.has(i.id));
    else if (key.startsWith("status:")) {
      const status = key.slice(7) as IssueStatus;
      const before = i.status;
      try {
        await api.updateIssue(project.id, i.id, { status });
        reload();
        showToast({
          message: t("issues.rowMenu.statusChanged", { number: i.number, status: label("issueStatus", status) }),
          undo: async () => {
            await api.updateIssue(project.id, i.id, { status: before });
            reload();
          },
        });
      } catch (e) {
        showToast({ message: (e as Error).message, tone: "error" });
      }
    } else if (key === "delete") {
      const ok = await confirm({
        title: t("issue.deleteTitle"),
        message: t("issue.deleteConfirm", { number: i.number, title: i.title }),
        confirmLabel: t("common:actions.delete"),
        danger: true,
      });
      if (ok) deleteLater(i);
    }
  }
  const togglePick = (id: string, on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  return (
    <div className={`split${iid ? " with-detail" : ""}`}>
      <div className="page" style={{ maxWidth: "none", width: "100%", overflow: "auto" }}>
        <div className="row wrap" style={{ marginBottom: 12 }}>
          {!embedded && <h1 style={{ margin: 0 }}>{t("issues.title")}</h1>}
          <div className="spacer" />
          {issuesOn && phone && (
            <>
              <input
                ref={cameraInput}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                data-testid="issue-camera-input"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  setPhotoForNew(await shrinkImage(file).then((p) => [p], () => undefined));
                  setCreating(true);
                }}
              />
              <button type="button" className="issue-camera" data-testid="issue-from-photo" onClick={() => cameraInput.current?.click()}>
                <Icon name="camera" />
                <span>{t("issues.actions.fromPhoto")}</span>
              </button>
            </>
          )}
          {issuesOn && (
            <button className="primary" data-shortcut="new" onClick={() => setCreating(true)}>
              {t("issues.actions.new")}
            </button>
          )}
          {phone ? (
            <>
              <MoreMenu
                items={[
                  { key: "model", label: t("issues.actions.newInModel") },
                  { key: "report", label: t("issues.actions.report") },
                  { key: "excel", label: t("issues.actions.exportExcel") },
                  ...(issuesOn ? [{ key: "import", label: t("bcfImport.title") }] : []),
                  {
                    key: "export",
                    label: pickedIds.length ? t("issues.actions.exportBcfCount", { n: pickedIds.length }) : t("bcfExport.title"),
                    disabled: !issues?.length,
                  },
                ]}
                onSelect={(key) => {
                  if (key === "model") navigate(`/projects/${project.id}/viewer`);
                  else if (key === "report") navigate(reportBuilderUrl(project.id, "issues"));
                  else if (key === "excel") window.location.assign(api.issueExportUrl(project.id, exportOpts));
                  else if (key === "import") setBcf("import");
                  else if (key === "export") setBcf("export");
                }}
              />
            </>
          ) : (
            <>
              <ReportShortcut module="issues" />
              <a className="btn" href={api.issueExportUrl(project.id, exportOpts)} download>
                {pickedIds.length ? t("issues.actions.exportExcelCount", { count: pickedIds.length }) : t("issues.actions.exportExcel")}
              </a>
              {issuesOn && <button onClick={() => setBcf("import")}>{t("bcfImport.title")}</button>}
              <button disabled={!issues?.length} onClick={() => setBcf("export")}>
                {pickedIds.length ? t("issues.actions.exportBcfCount", { n: pickedIds.length }) : t("bcfExport.title")}
              </button>
              <Link className="btn" to={`/projects/${project.id}/viewer`}>
                {t("issues.actions.newInModel")}
              </Link>
            </>
          )}
        </div>
        <FilterBar
          search={q}
          onSearch={(v) => setParam("q", v)}
          placeholder={t("issues.filters.search")}
          chips={chips}
          onClearAll={clearFilters}
          popover={
            <>
              <label htmlFor="issue-filter-status">{t("issues.columns.status")}</label>
              <select id="issue-filter-status" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">{t("issues.options.allStatuses")}</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>{label("issueStatus", s)}</option>
                ))}
              </select>
              <label htmlFor="issue-filter-party">{t("issues.filters.nextParty")}</label>
              <select id="issue-filter-party" value={party} onChange={(e) => setParam("taraf", e.target.value)}>
                <option value="">{t("issues.filters.all")}</option>
                {partyOptions.map(([id, name]) => (
                  <option key={id} value={id}>{name}</option>
                ))}
              </select>
              <label htmlFor="issue-filter-responsible">{t("issues.filters.responsible")}</label>
              <select id="issue-filter-responsible" value={responsibleFilter} onChange={(e) => setParam("sorumlu", e.target.value)}>
                <option value="">{t("issues.filters.all")}</option>
                {members?.map((m) => (
                  <option key={m.userId} value={m.userId}>{m.name}</option>
                ))}
              </select>
            </>
          }
          extra={
            <>
              {!phone && <ColumnChooser columns={columns} shown={cols.shown} onToggle={cols.toggle} />}
              {!phone && issuesOn && (
                <button disabled={!pickedIds.length} onClick={() => setBulk(true)}>
                  {t("issues.actions.bulkEdit", { count: pickedIds.length })}
                </button>
              )}
            </>
          }
        />
        {error && <p className="error">{error}</p>}
        {phone ? (
          <RecordCards
            label={t("issues.title")}
            selectedId={iid}
            onOpen={(id) => navigate(`/projects/${project.id}/issues/${id}${suffix}`)}
            emptyText={emptyText}
            emptyActions={emptyActions}
            groups={[
              {
                key: "",
                label: "",
                rows: shownIssues.map((i) => ({
                  id: i.id,
                  number: `#${i.number}`,
                  title: i.title,
                  meta: [typeText(i.type), issueNextParty(i, who) || null, issueResponsible(i, who) || null],
                  status: { label: label("issueStatus", i.status), tone: STATUS_CLASS[i.status] },
                  due: dueOf(i.dueDate, i.status === "closed"),
                  chips: i.priority === "high" || i.priority === "critical" ? [{ label: label("issuePriority", i.priority), tone: "danger" }] : [],
                })),
              },
            ]}
          />
        ) : (
          <div className="card" style={{ padding: 0 }}>
            <table className="issues-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      aria-label={t("common:actions.selectAll")}
                      checked={!!shownIssues.length && pickedIds.length === shownIssues.length}
                      onChange={(e) => setPicked(e.target.checked ? new Set(shownIssues.map((i) => i.id)) : new Set())}
                    />
                  </th>
                  <th style={{ width: 60 }}>{t("issues.columns.number")}</th>
                  <th>{t("issues.columns.title")}</th>
                  {cols.visible("type") && <th className="col-secondary" style={{ width: 110 }}>{t("issues.columns.type")}</th>}
                  {cols.visible("status") && <th style={{ width: 120 }}>{t("issues.columns.status")}</th>}
                  {cols.visible("priority") && <th className="col-secondary" style={{ width: 90 }}>{t("issues.columns.priority")}</th>}
                  {cols.visible("nextParty") && <th className="col-secondary" style={{ width: 150 }}>{t("issues.columns.nextParty")}</th>}
                  {cols.visible("responsible") && <th style={{ width: 150 }}>{t("issues.columns.responsible")}</th>}
                  {cols.visible("due") && <th className="col-secondary" style={{ width: 100 }}>{t("issues.columns.due")}</th>}
                  {cols.visible("updated") && <th className="col-secondary" style={{ width: 120 }}>{t("issues.columns.updated")}</th>}
                </tr>
              </thead>
              <tbody>
                {shownIssues.map((i) => (
                  <tr
                    key={i.id}
                    className={`clickable${i.id === iid ? " selected" : ""}`}
                    onClick={() => navigate(`/projects/${project.id}/issues/${i.id}${suffix}`)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setRowMenu({ x: e.clientX, y: e.clientY, issue: i });
                    }}
                  >
                    <td onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={t("issues.selectIssue")} checked={picked.has(i.id)} onChange={(e) => togglePick(i.id, e.target.checked)} />
                    </td>
                    <td className="muted">#{i.number}</td>
                    <td>
                      {i.title}
                      {/* A space in the text too: copied or read aloud, "BH-V01 Form", not "BH-V01Form" (#289). */}
                      {i.type && !cols.visible("type") && (
                        <>
                          {" "}
                          <span className="badge" style={{ marginLeft: 2 }}>
                            {typeText(i.type)}
                          </span>
                        </>
                      )}
                    </td>
                    {cols.visible("type") && <td className="muted col-secondary">{typeText(i.type) ?? "—"}</td>}
                    {cols.visible("status") && (
                      <td>
                        <span className={`badge ${STATUS_CLASS[i.status]}`}>{label("issueStatus", i.status)}</span>
                      </td>
                    )}
                    {cols.visible("priority") && <td className="col-secondary">{label("issuePriority", i.priority)}</td>}
                    {cols.visible("nextParty") && <td className="muted col-secondary">{issueNextParty(i, who) || "—"}</td>}
                    {cols.visible("responsible") && <td className="muted">{issueResponsible(i, who) || "—"}</td>}
                    {cols.visible("due") && <td className="muted col-secondary">{i.dueDate ? formatDay(i.dueDate.slice(0, 10)) : "—"}</td>}
                    {cols.visible("updated") && <td className="muted small col-secondary">{formatDate(i.updatedAt)}</td>}
                  </tr>
                ))}
                {issues && shownIssues.length === 0 && (
                  <tr>
                    <td colSpan={9} className="muted" style={{ padding: 0 }}>
                      <EmptyState text={emptyText ?? ""} actions={emptyActions} />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {iid && (
        <IssueDetail
          key={iid}
          issueId={iid}
          onChanged={reload}
          onDeleted={deleteLater}
          names={names}
        />
      )}
      {rowMenu && (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          label={t("issues.rowMenu.label", { number: rowMenu.issue.number })}
          items={rowMenuItems(rowMenu.issue)}
          onSelect={(key) => {
            const issue = rowMenu.issue;
            setRowMenu(null);
            void onRowMenu(key, issue);
          }}
          onClose={() => setRowMenu(null)}
        />
      )}
      {creating && (
        <NewIssueDialog
          initialPhotos={photoForNew}
          onClose={() => {
            setCreating(false);
            setPhotoForNew(undefined);
          }}
          onCreated={(issue) => {
            setCreating(false);
            setPhotoForNew(undefined);
            reload();
            navigate(`/projects/${project.id}/issues/${issue.id}${suffix}`);
          }}
        />
      )}
      {bcf === "export" && (
        <BcfExportDialog
          ids={pickedIds.length ? pickedIds : undefined}
          status={status || undefined}
          count={pickedIds.length || issues?.length || 0}
          onClose={() => setBcf(null)}
        />
      )}
      {bulk && (
        <BulkEditIssuesDialog ids={pickedIds} members={members} companies={companies} onClose={() => setBulk(false)} onDone={() => { reload(); setPicked(new Set()); }} />
      )}
      {bcf === "import" && <BcfImportDialog onClose={() => setBcf(null)} onImported={reload} />}
    </div>
  );
}

function IssueDetail({ issueId, onChanged, onDeleted, names }: { issueId: string; onChanged(): void; onDeleted(issue: IssueDto): void; names: Map<string, string> }) {
  const { t } = useTranslation(["coordination", "common"]);
  const label = useLabel();
  const project = useProject();
  const { user } = useAuth();
  const { data: issue, error, setData } = useLoad(() => api.issue(project.id, issueId), [project.id, issueId]);
  const { data: comments, reload: reloadComments } = useLoad(() => api.comments(project.id, issueId), [project.id, issueId]);
  const { data: members } = useLoad(() => api.members(project.id), [project.id]);
  const { data: projectCompanies } = useLoad(() => api.projectCompanies(project.id), [project.id]);
  const companies = projectCompanies;
  const { data: roles } = useLoad(() => api.roles(project.id).catch(() => []), [project.id]);
  const [rootCause, setRootCause] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const { confirm } = useAsk();
  const panelRef = useRevealOnNarrow<HTMLElement>(issue?.id);
  // Further viewpoints (BCF topics may carry several); loaded only when there are any.
  const extra = issue?.extraViewpointCount ?? 0;
  const { data: viewpoints } = useLoad(
    () => (extra ? api.issueViewpoints(project.id, issueId) : Promise.resolve([])),
    [project.id, issueId, extra],
  );

  if (error) return <aside className="panel right"><p className="error">{error}</p></aside>;
  if (!issue) return <aside className="panel right"><LoadingIndicator /></aside>;
  const canEdit = project.isProjectAdmin || issue.createdBy === user?.id || issue.assigneeUserId === user?.id;
  const viewerHref = (vp: { fileVersionIds: string[] }, guid?: string) =>
    `/projects/${project.id}/viewer?v=${vp.fileVersionIds.join(",")}&issue=${issue.id}${guid ? `&vp=${guid}` : ""}`;
  const viewerLink = issue.viewpoint ? viewerHref(issue.viewpoint) : null;

  // Deleting: project administrators and the creator (the server checks too).
  const canDelete = project.isProjectAdmin || issue.createdBy === user?.id;

  async function remove() {
    if (!issue) return;
    const ok = await confirm({
      title: t("issue.deleteTitle"),
      message: t("issue.deleteConfirm", { number: issue.number, title: issue.title }),
      confirmLabel: t("common:actions.delete"),
      danger: true,
    });
    if (!ok) return;
    // The page deletes it when the "Geri al" note is gone.
    onDeleted(issue);
  }

  async function update(patch: Partial<IssueDto>) {
    setMsg(null);
    try {
      setData(await api.updateIssue(project.id, issueId, patch));
      onChanged();
    } catch (e) {
      // Offline: shown at once, sent with the queue (a conflict is resolved on the sync screen).
      if (isQueuedOffline(e)) setData((d) => (d ? { ...d, ...patch } : d));
      setMsg((e as Error).message);
    }
  }

  return (
    <aside className="panel right" ref={panelRef}>
      <div className="muted small">
        #{issue.number} · {issue.createdByName} · {formatDate(issue.createdAt)}
      </div>
      <h2 style={{ marginTop: 4 }}>{issue.title}</h2>
      {viewerLink && issue.viewpoint?.snapshot && (
        <Link to={viewerLink}>
          <img src={issue.viewpoint.snapshot} alt={t("issue.viewpoint")} style={{ width: "100%", borderRadius: 6, border: "1px solid var(--border)" }} />
        </Link>
      )}
      {viewerLink && (
        <Link className="btn" style={{ marginTop: 8 }} to={viewerLink}>
          {t("issue.actions.openInModel")}
        </Link>
      )}
      {viewpoints && viewpoints.length > 1 && (
        <div className="bcf-viewpoints">
          {viewpoints.map((v, n) => (
            <Link key={v.guid} to={viewerHref(v.viewpoint, v.guid)} title={t("issue.viewpointN", { n: n + 1 })}>
              {v.viewpoint.snapshot ? <img src={v.viewpoint.snapshot} alt={t("issue.viewpointN", { n: n + 1 })} /> : null}
              {t("issue.viewpointN", { n: n + 1 })}
            </Link>
          ))}
        </div>
      )}
      {issue.description && <p style={{ whiteSpace: "pre-wrap" }}>{issue.description}</p>}
      {(issue.labels?.length || issue.stage) && (
        <div className="row wrap" style={{ gap: 4, marginTop: 6 }}>
          {issue.labels?.map((l) => (
            <span key={l} className="badge">
              {l}
            </span>
          ))}
          {issue.stage && <span className="badge info">{issue.stage}</span>}
        </div>
      )}
      {issue.importedFrom && (
        <p className="muted small" style={{ margin: "6px 0" }}>
          {issue.importedFrom.fileName
            ? t("issue.importedFromFile", { version: issue.importedFrom.version, file: issue.importedFrom.fileName })
            : t("issue.importedFrom", { version: issue.importedFrom.version })}
          {issue.importedFrom.assignedTo ? ` · ${t("issue.assignedInFile", { name: issue.importedFrom.assignedTo })}` : ""}
        </p>
      )}
      <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
        <button onClick={() => setExporting(true)}>{t("bcfExport.title")}</button>
        {canDelete && (
          <button className="danger" onClick={() => void remove()}>
            {t("issue.actions.delete")}
          </button>
        )}
      </div>
      {exporting && <BcfExportDialog ids={[issue.id]} count={1} onClose={() => setExporting(false)} />}
      <IssueLinks projectId={project.id} issueId={issue.id} canEdit={canEdit} />
      <IssueForms projectId={project.id} issueId={issue.id} />
      <LocationLinkField projectId={project.id} kind="issue" targetId={issue.id} disabled={!canEdit} />

      <div className="row" style={{ marginTop: 12 }}>
        <div style={{ flex: 1 }}>
          <label>{t("common:fields.status")}</label>
          <select disabled={!canEdit} value={issue.status} onChange={(e) => void update({ status: e.target.value as IssueStatus })}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {label("issueStatus", s)}
              </option>
            ))}
          </select>
        </div>
        <div style={{ flex: 1 }}>
          <label>{t("common:fields.priority")}</label>
          <select disabled={!canEdit} value={issue.priority} onChange={(e) => void update({ priority: e.target.value as IssuePriority })}>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {label("issuePriority", p)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="row">
        <div style={{ flex: 1 }}>
          <label>{t("common:fields.assignee")}</label>
          {/* A person, or a company without a person (Bugün counts both as "assigned to me", #206). */}
          <select
            disabled={!canEdit}
            value={issue.assigneeUserId ? `user:${issue.assigneeUserId}` : issue.assigneeCompanyId ? `company:${issue.assigneeCompanyId}` : ""}
            onChange={(e) => {
              const [kind, id] = e.target.value.split(":");
              void update({ assigneeUserId: kind === "user" ? id! : null, assigneeCompanyId: kind === "company" ? id! : null });
            }}
          >
            <option value="">{issue.importedFrom?.assignedTo ? t("issues.assignee.imported", { email: issue.importedFrom.assignedTo }) : "—"}</option>
            {issue.assigneeUserId && members && !members.some((m) => m.userId === issue.assigneeUserId) && (
              <option value={`user:${issue.assigneeUserId}`}>
                {issue.assigneeName ? t("issues.assignee.notMember", { name: issue.assigneeName }) : t("issues.assignee.formerMember")}
              </option>
            )}
            <optgroup label={t("issues.assignee.people")}>
              {members?.map((m) => (
                <option key={m.userId} value={`user:${m.userId}`}>
                  {m.name}
                </option>
              ))}
            </optgroup>
            {!!projectCompanies?.length && (
              <optgroup label={t("issues.assignee.companies")}>
                {projectCompanies.map((c) => (
                  <option key={c.id} value={`company:${c.id}`}>
                    {t("issues.assignee.company", { name: c.name })}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        <div style={{ flex: 1 }}>
          <label>{t("common:fields.dueDate")}</label>
          <DateInput
            disabled={!canEdit}
            value={issue.dueDate ?? ""}
            onChange={(v) => void update({ dueDate: v || null })}
          />
        </div>
      </div>
      <AssignedParty
        companies={companies}
        roles={roles}
        companyId={issue.assigneeCompanyId ?? ""}
        roleId={issue.assigneeRoleId ?? ""}
        disabled={!canEdit}
        onCompany={(v) => void update({ assigneeCompanyId: v || null })}
        onRole={(v) => void update({ assigneeRoleId: v || null })}
      />
      <label htmlFor="issue-root-cause">{t("issueFields.rootCause")}</label>
      <input
        id="issue-root-cause"
        disabled={!canEdit}
        maxLength={2000}
        value={rootCause ?? issue.rootCause ?? ""}
        onChange={(e) => setRootCause(e.target.value)}
        onBlur={() => {
          if (rootCause !== null && rootCause !== (issue.rootCause ?? "")) void update({ rootCause: rootCause.trim() || null });
          setRootCause(null);
        }}
      />
      <WatcherPicker members={members} value={issue.watcherUserIds ?? []} disabled={!canEdit} onChange={(v) => void update({ watcherUserIds: v })} />
      <CustomFieldInputs
        fields={project.issueFields ?? []}
        values={issue.customFields ?? {}}
        disabled={!canEdit}
        onChange={(v) => void update({ customFields: v })}
      />
      <IssuePhotos projectId={project.id} issue={issue} canEdit={canEdit} canRemove={(by) => project.isProjectAdmin === true || by === user?.id} />
      {!canEdit && <p className="muted small">{t("issue.editHint")}</p>}
      {msg && <p className="error">{msg}</p>}

      <h3 style={{ marginTop: 20 }}>{t("issue.comments")}</h3>
      {comments?.length === 0 && <p className="muted small">{t("issue.noComments")}</p>}
      {comments?.map((c) => (
        <div key={c.id} style={{ borderBottom: "1px solid var(--border)", padding: "8px 0" }}>
          <div className="small">
            <strong>{c.importedAuthor ?? c.authorName ?? names.get(c.authorId)}</strong> <span className="muted">{formatDate(c.createdAt)}</span>
          </div>
          <div style={{ whiteSpace: "pre-wrap" }}>{c.body}</div>
        </div>
      ))}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!comment.trim()) return;
          try {
            await api.addComment(project.id, issueId, comment);
            setComment("");
            reloadComments();
            onChanged();
          } catch (err) {
            setMsg((err as Error).message);
          }
        }}
      >
        <textarea placeholder={t("issue.commentPlaceholder")} value={comment} onChange={(e) => setComment(e.target.value)} style={{ marginTop: 8 }} />
        <div className="dialog-actions" style={{ marginTop: 8 }}>
          <button className="primary" disabled={!comment.trim()}>
            {t("common:actions.send")}
          </button>
        </div>
      </form>
    </aside>
  );
}
