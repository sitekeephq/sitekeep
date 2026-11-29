/**
 * "Başlangıç" on a new project's Bugün page (#207 §2): five first steps, each with a link to where it is
 * done and a tick once it is. Project administrators only; hidden when all five are done or when the
 * person closes it (remembered per project in this browser).
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { GETTING_STARTED_STEPS, type GettingStartedDto } from "@sitekeep/shared";
import { get } from "../../../shared/api/client";
import { useLoad, useProject } from "../../../app/context/project";
import { remembered, remember } from "../../../shared/lib/remember";
import "./getting-started.css";

type Step = (typeof GETTING_STARTED_STEPS)[number];

/** Where each step is done, under /projects/:pid/. */
export const STEP_LINKS: Record<Step, string> = {
  members: "settings?sekme=uyeler",
  folderStructure: "files",
  naming: "settings?sekme=isimlendirme",
  upload: "files",
  review: "reviews",
};

const hiddenKey = (projectId: string) => `cde.gettingStarted.hidden.${projectId}`;

export function GettingStarted() {
  const { t } = useTranslation("projects");
  const project = useProject();
  const [hidden, setHidden] = useState(() => remembered(hiddenKey(project.id)) === "1");
  const show = project.isProjectAdmin && !project.closedAt && !hidden;
  const { data } = useLoad(
    () => (show ? get<GettingStartedDto>(`/projects/${project.id}/getting-started`) : Promise.resolve(null)),
    [project.id, show],
  );
  if (!show || !data) return null;
  const done = GETTING_STARTED_STEPS.filter((s) => data[s]).length;
  if (done === GETTING_STARTED_STEPS.length) return null;
  return (
    <section className="card getting-started" aria-labelledby="gs-title" data-testid="getting-started">
      <div className="row">
        <h2 id="gs-title" style={{ margin: 0 }}>
          {t("gettingStarted.title")}
        </h2>
        <span className="muted small">{t("gettingStarted.progress", { done, total: GETTING_STARTED_STEPS.length })}</span>
        <div className="spacer" />
        <button
          type="button"
          className="ghost small"
          onClick={() => {
            remember(hiddenKey(project.id), "1");
            setHidden(true);
          }}
        >
          {t("gettingStarted.hide")}
        </button>
      </div>
      <div className="gs-bar" role="progressbar" aria-valuemin={0} aria-valuemax={GETTING_STARTED_STEPS.length} aria-valuenow={done} aria-label={t("gettingStarted.title")}>
        <span style={{ width: `${(done / GETTING_STARTED_STEPS.length) * 100}%` }} />
      </div>
      <ol className="gs-steps">
        {GETTING_STARTED_STEPS.map((s) => (
          <li key={s} className={data[s] ? "done" : undefined}>
            <span className="gs-mark" aria-hidden="true">
              {data[s] ? "✓" : ""}
            </span>
            <div className="gs-text">
              <strong>{t(`gettingStarted.steps.${s}.title`)}</strong>
              <span className="muted small">{t(`gettingStarted.steps.${s}.body`)}</span>
            </div>
            {data[s] ? (
              <span className="badge ok">{t("gettingStarted.done")}</span>
            ) : (
              <Link className="gs-go" to={`/projects/${project.id}/${STEP_LINKS[s]}`}>
                {t(`gettingStarted.steps.${s}.action`)}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
