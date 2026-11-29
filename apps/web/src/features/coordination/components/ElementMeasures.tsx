/**
 * "Ölçüler" under the properties of the selected element (#207 P3, volume measurement): volume and area from
 * the mesh, axis length and the oriented box, from the core quantity index (docs/features/QUANTITIES.md).
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ElementMeasuresDto } from "@sitekeep/shared";
import { ApiError } from "../../../shared/api/api";
import { post } from "../../../shared/api/client";
import { formatNumber } from "../../../shared/lib/format";
import { useProject } from "../../../app/context/project";

export function ElementMeasures({ versionId, guid }: { versionId: string; guid: string | null }) {
  const { t } = useTranslation("coordination");
  const project = useProject();
  const [data, setData] = useState<ElementMeasuresDto["elements"][number] | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "preparing" | "error">("loading");

  useEffect(() => {
    if (!guid) return;
    let alive = true;
    setState("loading");
    post<ElementMeasuresDto>(`/projects/${project.id}/versions/${versionId}/measures`, { guids: [guid] }).then(
      (r) => {
        if (!alive) return;
        setData(r.elements[0] ?? null);
        setState("ready");
      },
      (e: unknown) => alive && setState(e instanceof ApiError && e.status === 409 ? "preparing" : "error"),
    );
    return () => {
      alive = false;
    };
  }, [project.id, versionId, guid]);

  if (!guid) return null;
  const n = (v: number | null | undefined, unit: string, digits = 3) => (v === null || v === undefined ? "—" : `${formatNumber(v, { maximumFractionDigits: digits })} ${unit}`);
  return (
    <section className="element-measures" aria-label={t("measures.title")} data-testid="element-measures">
      <h4 style={{ margin: "8px 0 4px" }}>{t("measures.title")}</h4>
      {state === "loading" && <p className="muted small">{t("measures.loading")}</p>}
      {state === "preparing" && <p className="muted small">{t("measures.preparing")}</p>}
      {state === "error" && <p className="muted small">{t("measures.unavailable")}</p>}
      {state === "ready" && (
        <table className="props-table">
          <tbody>
            <tr>
              <th>{t("measures.volume")}</th>
              <td>{n(data?.volume, "m³")}</td>
            </tr>
            <tr>
              <th>{t("measures.area")}</th>
              <td>{n(data?.area, "m²", 2)}</td>
            </tr>
            <tr>
              <th>{t("measures.length")}</th>
              <td>{n(data?.length, "m", 2)}</td>
            </tr>
            <tr>
              <th>{t("measures.box")}</th>
              <td>{data?.box ? data.box.map((x) => formatNumber(x, { maximumFractionDigits: 2 })).join(" × ") + " m" : "—"}</td>
            </tr>
          </tbody>
        </table>
      )}
      {state === "ready" && !data?.volume && !data?.area && <p className="muted small">{t("measures.none")}</p>}
    </section>
  );
}
