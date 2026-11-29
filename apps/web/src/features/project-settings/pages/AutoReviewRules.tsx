import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  AUTO_REVIEW_EVENTS,
  type AutoReviewEvent,
  type AutoReviewInitiator,
  type AutoReviewRuleDto,
  type AutoReviewRuleInput,
  type AutoReviewTestDto,
} from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { autoReviewsApi, type AutoReviewRunItemDto } from "../../../shared/api/api-auto-reviews";
import { useAuth } from "../../../app/context/auth";
import { useLoad, useProject } from "../../../app/context/project";
import { useAsk } from "../../../shared/ui/Ask";
import { Dialog } from "../../../shared/ui/Dialog";
import { formatDate } from "../../../shared/lib/format";
import { FolderTree } from "../../documents/components/FolderTree";

/**
 * Project Settings → Otomatik İnceleme Kuralları (#213, Forma "Review auto-triggers"): rules that
 * start a review with a template when files arrive in their folders.
 */
export function AutoReviewRules() {
  const { t } = useTranslation(["projectSettings", "common"]);
  const { confirm } = useAsk();
  const project = useProject();
  const { data: rules, error, reload } = useLoad(() => autoReviewsApi.list(project.id), [project.id]);
  const { data: templates } = useLoad(() => api.workflowTemplates(project.id, "review").catch(() => []), [project.id]);
  const [editing, setEditing] = useState<AutoReviewRuleDto | "new" | null>(null);
  const [runsOf, setRunsOf] = useState<AutoReviewRuleDto | null>(null);
  const [testOf, setTestOf] = useState<AutoReviewRuleDto | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>) {
    setMsg(null);
    try {
      await fn();
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  async function remove(r: AutoReviewRuleDto) {
    const ok = await confirm({
      title: t("autoReviews.remove.title"),
      message: t("autoReviews.remove.confirm", { name: r.name }),
      confirmLabel: t("common:actions.delete"),
      danger: true,
    });
    if (ok) await act(() => autoReviewsApi.remove(project.id, r.id));
  }

  const eventText = (events: readonly AutoReviewEvent[]) => events.map((e) => t(`autoReviews.events.${e}`)).join(", ");

  return (
    <div className="stack" data-testid="auto-review-rules">
      <div className="row wrap">
        <p className="muted" style={{ margin: 0, flex: 1, minWidth: 240 }}>
          {t("autoReviews.description")}
        </p>
        <button className="primary" onClick={() => setEditing("new")} disabled={!templates?.length}>
          {t("autoReviews.actions.add")}
        </button>
      </div>
      {templates && templates.length === 0 && <p className="muted small">{t("autoReviews.noTemplates")}</p>}
      {error && <p className="error">{error}</p>}
      {msg && <p className="error">{msg}</p>}
      {rules?.length === 0 && <p className="muted">{t("autoReviews.empty")}</p>}
      {rules?.map((r) => (
        <div key={r.id} className="card stack" style={{ gap: 6 }} data-testid="auto-review-rule">
          <div className="row wrap">
            <strong>{r.name}</strong>
            {!r.enabled && <span className="badge">{t("autoReviews.off")}</span>}
            <div className="spacer" />
            <button className="small" onClick={() => setTestOf(r)}>
              {t("autoReviews.actions.test")}
            </button>
            <button className="small" onClick={() => setRunsOf(r)}>
              {t("autoReviews.actions.runs")}
            </button>
            <button className="small" onClick={() => void act(() => autoReviewsApi.update(project.id, r.id, { enabled: !r.enabled }))}>
              {t(r.enabled ? "autoReviews.actions.disable" : "autoReviews.actions.enable")}
            </button>
            <button className="small" onClick={() => setEditing(r)}>
              {t("autoReviews.actions.edit")}
            </button>
            <button className="small danger" onClick={() => void remove(r)}>
              {t("autoReviews.actions.delete")}
            </button>
          </div>
          <span className="muted small">
            {t("autoReviews.summary", { folders: r.folderIds.length, events: eventText(r.events), template: r.templateName ?? "—" })}
            {r.titlePattern ? ` · "${r.titlePattern}"` : ""}
          </span>
          <span className="muted small">
            {t("autoReviews.owner", { name: r.ownerName ?? "—" })} ·{" "}
            {r.initiator === "owner" ? t("autoReviews.initiator.owner", { name: r.ownerName ?? "—" }) : t("autoReviews.initiator.uploader")}
          </span>
          {r.lastRun && (
            <span className="small">
              {t("autoReviews.lastRun", { at: formatDate(r.lastRun.at), status: t(`autoReviews.status.${r.lastRun.status}`), count: r.lastRun.files })}
              {r.lastRun.error ? ` — ${r.lastRun.error}` : ""}
            </span>
          )}
        </div>
      ))}
      {editing && templates && (
        <RuleEditor
          rule={editing === "new" ? null : editing}
          templates={templates.map((x) => ({ id: x.id, name: x.name }))}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      {runsOf && <RunsDialog rule={runsOf} onClose={() => setRunsOf(null)} />}
      {testOf && (
        <Dialog title={t("autoReviews.test.title")} onClose={() => setTestOf(null)} wide>
          <TestPanel
            input={{ folderIds: testOf.folderIds, includeSubfolders: testOf.includeSubfolders, templateId: testOf.templateId, titlePattern: testOf.titlePattern, name: testOf.name }}
          />
        </Dialog>
      )}
    </div>
  );
}

interface TestInput {
  folderIds: string[];
  includeSubfolders: boolean;
  templateId: string;
  titlePattern: string | null;
  name: string;
}

/** "Which folders / files would trigger" and the title a review would get. */
function TestPanel({ input }: { input: TestInput }) {
  const { t } = useTranslation("projectSettings");
  const project = useProject();
  const [result, setResult] = useState<AutoReviewTestDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(input);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      autoReviewsApi.test(project.id, input).then(
        (r) => {
          if (!alive) return;
          setResult(r);
          setError(null);
        },
        (e: Error) => {
          if (alive) setError(e.message);
        },
      );
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, key]);
  if (error) return <p className="error">{error}</p>;
  if (!result) return null;
  return (
    <div className="stack" style={{ gap: 4 }} data-testid="auto-review-test">
      {result.problems.map((p) => (
        <p key={p} className="error small" style={{ margin: 0 }}>
          {p}
        </p>
      ))}
      <strong className="small">{t("autoReviews.test.folders", { count: result.folders.length })}</strong>
      {result.folders.length === 0 && <span className="muted small">{t("autoReviews.test.none")}</span>}
      <ul className="small" style={{ margin: 0, maxHeight: 160, overflow: "auto" }}>
        {result.folders.slice(0, 200).map((f) => (
          <li key={f.id} className={f.direct ? undefined : "muted"}>
            {f.path}
          </li>
        ))}
      </ul>
      <span className="small">{t("autoReviews.test.files", { count: result.filesTotal })}</span>
      {result.files.length > 0 && (
        <ul className="small muted" style={{ margin: 0, maxHeight: 120, overflow: "auto" }}>
          {result.files.map((f) => (
            <li key={f.id}>
              {f.folderPath} / {f.name}
            </li>
          ))}
        </ul>
      )}
      <span className="small">{result.sampleTitle ? t("autoReviews.test.sampleTitle", { title: result.sampleTitle }) : t("autoReviews.test.noTitle")}</span>
    </div>
  );
}

function RuleEditor({
  rule,
  templates,
  onClose,
  onSaved,
}: {
  rule: AutoReviewRuleDto | null;
  templates: { id: string; name: string }[];
  onClose(): void;
  onSaved(): void;
}) {
  const { t } = useTranslation(["projectSettings", "common"]);
  const project = useProject();
  const { user } = useAuth();
  const [name, setName] = useState(rule?.name ?? "");
  const [folderIds, setFolderIds] = useState<string[]>(rule?.folderIds ?? []);
  const [sub, setSub] = useState(rule?.includeSubfolders ?? false);
  const [events, setEvents] = useState<AutoReviewEvent[]>(rule?.events ?? ["upload", "copy"]);
  const [templateId, setTemplateId] = useState(rule?.templateId ?? templates[0]?.id ?? "");
  const [title, setTitle] = useState(rule?.titlePattern ?? "");
  const [initiator, setInitiator] = useState<AutoReviewInitiator>(rule?.initiator ?? "uploader");
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [picked, setPicked] = useState<string>(project.rootFolderId);
  const [pattern, setPattern] = useState("");
  const [found, setFound] = useState<{ id: string; path: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const owner = rule ? (rule.ownerId === user?.id ? null : rule.ownerName) : null;

  async function find() {
    setError(null);
    try {
      setFound((await autoReviewsApi.foldersByPath(project.id, pattern)).folders);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function save() {
    setError(null);
    if (!folderIds.length) return setError(t("autoReviews.noFolders"));
    const input: AutoReviewRuleInput = {
      name: name.trim(),
      enabled,
      folderIds,
      includeSubfolders: sub,
      events,
      templateId,
      titlePattern: title.trim() || null,
      initiator,
    };
    setBusy(true);
    try {
      if (rule) await autoReviewsApi.update(project.id, rule.id, input);
      else await autoReviewsApi.create(project.id, input);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={rule ? rule.name : t("autoReviews.actions.add")} onClose={onClose} wide>
      <label htmlFor="ar-name">{t("autoReviews.fields.name")}</label>
      <input id="ar-name" value={name} onChange={(e) => setName(e.target.value)} />
      <label htmlFor="ar-template">{t("autoReviews.fields.template")}</label>
      <select id="ar-template" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
        {templates.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
      <label>{t("autoReviews.fields.events")}</label>
      <div className="row wrap" style={{ gap: 12 }}>
        {AUTO_REVIEW_EVENTS.map((ev) => (
          <label key={ev} className="check" style={{ margin: 0 }}>
            <input
              type="checkbox"
              checked={events.includes(ev)}
              onChange={(e) => setEvents((cur) => (e.target.checked ? [...cur, ev] : cur.filter((x) => x !== ev)))}
            />{" "}
            {t(`autoReviews.events.${ev}`)}
          </label>
        ))}
      </div>
      <label htmlFor="ar-title">{t("autoReviews.fields.title")}</label>
      <input id="ar-title" className="mono" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="{discipline} Onay - Otomatik" /* i18n-ok: pattern example (data) */ />
      <p className="muted small" style={{ marginTop: 2 }}>
        {t("autoReviews.titleHelp")}
      </p>
      <label htmlFor="ar-initiator">{t("autoReviews.fields.initiator")}</label>
      <select id="ar-initiator" value={initiator} onChange={(e) => setInitiator(e.target.value as AutoReviewInitiator)}>
        <option value="uploader">{t("autoReviews.initiator.uploader")}</option>
        <option value="owner">{owner ? t("autoReviews.initiator.owner", { name: owner }) : t("autoReviews.initiator.ownerYou")}</option>
      </select>
      <label>{t("autoReviews.fields.folders")}</label>
      <div className="card" style={{ maxHeight: 200, overflow: "auto", padding: "8px 0" }}>
        <FolderTree projectId={project.id} rootId={project.rootFolderId} activeId={picked} version={0} onSelect={setPicked} />
      </div>
      <div className="row wrap" style={{ marginTop: 6 }}>
        <button className="small" disabled={folderIds.includes(picked)} onClick={() => setFolderIds((c) => [...c, picked])}>
          {t("autoReviews.actions.addFolder")}
        </button>
        <label className="check" style={{ margin: 0 }}>
          <input type="checkbox" checked={sub} onChange={(e) => setSub(e.target.checked)} /> {t("autoReviews.fields.includeSubfolders")}
        </label>
      </div>
      <p className="muted small" style={{ marginBottom: 2 }}>
        {t("autoReviews.pathHelp")}
      </p>
      <div className="row">
        <input
          aria-label={t("autoReviews.pathHelp")}
          className="mono"
          value={pattern}
          onChange={(e) => {
            setPattern(e.target.value);
            setFound(null);
          }}
          placeholder={t("autoReviews.pathPlaceholder")}
        />
        <button className="small" disabled={!pattern.trim()} onClick={() => void find()}>
          {t("autoReviews.actions.findFolders")}
        </button>
      </div>
      {found && (
        <div className="row wrap small">
          <span>{t("autoReviews.foundFolders", { count: found.length })}</span>
          {found.length > 0 && (
            <button
              className="small"
              onClick={() => {
                setFolderIds((c) => [...new Set([...c, ...found.map((f) => f.id)])]);
                setFound(null);
                setPattern("");
              }}
            >
              {t("autoReviews.actions.addFound", { count: found.length })}
            </button>
          )}
        </div>
      )}
      {folderIds.length > 0 && (
        <SelectedFolders folderIds={folderIds} onRemove={(id) => setFolderIds((c) => c.filter((x) => x !== id))} />
      )}
      <label className="check" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {t("autoReviews.fields.enabled")}
      </label>
      {folderIds.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary>{t("autoReviews.test.title")}</summary>
          <TestPanel input={{ folderIds, includeSubfolders: sub, templateId, titlePattern: title || null, name }} />
        </details>
      )}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button onClick={onClose}>{t("common:actions.cancel")}</button>
        <button className="primary" disabled={busy || !name.trim() || !events.length || !templateId} onClick={() => void save()}>
          {t("common:actions.save")}
        </button>
      </div>
    </Dialog>
  );
}

/** The rule's folders with their paths (from the test endpoint, which resolves them). */
function SelectedFolders({ folderIds, onRemove }: { folderIds: string[]; onRemove(id: string): void }) {
  const { t } = useTranslation("projectSettings");
  const project = useProject();
  const [paths, setPaths] = useState<Map<string, string>>(new Map());
  const key = folderIds.join(",");
  useEffect(() => {
    let alive = true;
    autoReviewsApi.test(project.id, { folderIds }).then(
      (r) => alive && setPaths(new Map(r.folders.map((f) => [f.id, f.path]))),
      () => undefined,
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, key]);
  return (
    <ul className="small" style={{ margin: "6px 0 0", maxHeight: 180, overflow: "auto" }} data-testid="auto-review-folders">
      {folderIds.map((id) => (
        <li key={id} className="row" style={{ gap: 6 }}>
          <span style={{ flex: 1 }}>{paths.get(id) ?? "…"}</span>
          <button className="small" onClick={() => onRemove(id)}>
            {t("autoReviews.actions.remove")}
          </button>
        </li>
      ))}
    </ul>
  );
}

function RunsDialog({ rule, onClose }: { rule: AutoReviewRuleDto; onClose(): void }) {
  const { t } = useTranslation("projectSettings");
  const project = useProject();
  const { data, error } = useLoad(() => autoReviewsApi.runs(project.id, rule.id), [project.id, rule.id]);
  return (
    <Dialog title={`${t("autoReviews.runs.title")} — ${rule.name}`} onClose={onClose} wide>
      {error && <p className="error">{error}</p>}
      {data?.length === 0 && <p className="muted">{t("autoReviews.runs.empty")}</p>}
      {data && data.length > 0 && (
        <ul className="small" style={{ margin: 0 }}>
          {data.map((r: AutoReviewRunItemDto) => (
            <li key={r.id}>
              {formatDate(r.at)} · {r.fileName} · {t(`autoReviews.events.${r.event}`)} · {r.actorName ?? "—"} · {t(`autoReviews.status.${r.status}`)}
              {r.error ? ` — ${r.error}` : ""}
              {r.reviewId && (
                <>
                  {" "}
                  · <Link to={`/projects/${project.id}/reviews/${r.reviewId}`}>{t("autoReviews.runs.openReview")}</Link>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
