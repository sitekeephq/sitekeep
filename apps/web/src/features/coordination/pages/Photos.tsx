/**
 * Fotoğraflar (#207): the project's issue photos and image files in one gallery — filters for
 * source, date range, tag and location in the address, lazy thumbnails, a lightbox with the
 * record link and the tags (editable by who may change the record).
 */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { PhotoDto, PhotoListDto } from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { formatDate } from "../../../shared/lib/format";
import { useProject } from "../../../app/context/project";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";
import { Dialog } from "../../../shared/ui/Dialog";
import { DateInput } from "../../../shared/ui/DateInput";

const FILTERS = ["source", "from", "to", "tag", "location"] as const;

export function PhotosPage() {
  const { t } = useTranslation(["coordination", "common"]);
  const project = useProject();
  const [params, setParams] = useSearchParams();
  const filter = Object.fromEntries(FILTERS.map((k) => [k, params.get(k) ?? ""])) as Record<(typeof FILTERS)[number], string>;
  const key = FILTERS.map((k) => filter[k]).join("|");
  const [data, setData] = useState<PhotoListDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    api.photos(project.id, filter).then(
      (d) => alive && setData(d),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, key]);

  const set = (k: (typeof FILTERS)[number], v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const filtered = FILTERS.some((k) => !!filter[k]);
  const items = data?.items ?? [];
  const replace = (p: PhotoDto) => setData((d) => (d ? { ...d, items: d.items.map((x) => (x.key === p.key ? p : x)), tags: [...new Set([...d.tags, ...p.tags])].sort() } : d));

  return (
    <div className="page photos-page">
      <div className="row wrap">
        <h1 style={{ margin: 0 }}>{t("photos.title")}</h1>
        {data && <span className="muted small">{t("photos.count", { count: items.length })}</span>}
      </div>
      <p className="muted small">{t("photos.intro")}</p>
      <div className="row wrap" style={{ gap: 8, alignItems: "flex-end" }} data-testid="photo-filters">
        <label>
          <span className="small muted">{t("photos.source")}</span>
          <select value={filter.source} onChange={(e) => set("source", e.target.value)} aria-label={t("photos.source")}>
            <option value="">{t("photos.allSources")}</option>
            <option value="issue">{t("photos.sources.issue")}</option>
            <option value="file">{t("photos.sources.file")}</option>
            <option value="form">{t("photos.sources.form")}</option>
          </select>
        </label>
        <label>
          <span className="small muted">{t("photos.from")}</span>
          <DateInput value={filter.from} onChange={(v) => set("from", v)} aria-label={t("photos.from")} />
        </label>
        <label>
          <span className="small muted">{t("photos.to")}</span>
          <DateInput value={filter.to} onChange={(v) => set("to", v)} aria-label={t("photos.to")} />
        </label>
        <label>
          <span className="small muted">{t("photos.tag")}</span>
          <select value={filter.tag} onChange={(e) => set("tag", e.target.value)} aria-label={t("photos.tag")}>
            <option value="">{t("photos.allTags")}</option>
            {data?.tags.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
            {filter.tag && !data?.tags.includes(filter.tag) && <option value={filter.tag}>{filter.tag}</option>}
          </select>
        </label>
        <label>
          <span className="small muted">{t("photos.location")}</span>
          <select value={filter.location} onChange={(e) => set("location", e.target.value)} aria-label={t("photos.location")}>
            <option value="">{t("photos.allLocations")}</option>
            {data?.locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      {!data && !error && <LoadingIndicator />}
      {data && items.length === 0 && (
        <div className="card empty-cell" style={{ marginTop: 12 }} data-testid="photos-empty">
          <strong>{t(filtered ? "photos.emptyFiltered" : "photos.empty")}</strong>
          {!filtered && <span>{t("photos.emptyHint")}</span>}
        </div>
      )}
      {data?.truncated && <p className="muted small">{t("photos.truncated", { count: items.length })}</p>}
      {items.length > 0 && (
        <div className="photo-grid" data-testid="photo-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 8, marginTop: 12 }}>
          {items.map((p, i) => (
            <button key={p.key} type="button" className="card photo-tile" style={{ padding: 0, overflow: "hidden", textAlign: "left" }} onClick={() => setOpen(i)} data-testid="photo-tile">
              <img src={p.url} alt={p.title} loading="lazy" decoding="async" style={{ width: "100%", aspectRatio: "4 / 3", objectFit: "cover", display: "block", background: "var(--surface-2)" }} />
              <div style={{ padding: "4px 8px" }} className="small">
                <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={p.title}>
                  {p.title}
                </div>
                <div className="muted">
                  {formatDate(p.takenAt)}
                  {p.locationName ? ` · ${p.locationName}` : ""}
                </div>
                {p.tags.length > 0 && (
                  <div className="row wrap" style={{ gap: 2 }}>
                    {p.tags.map((tag) => (
                      <span key={tag} className="badge">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
      {open !== null && items[open] && (
        <Lightbox
          photo={items[open]!}
          onClose={() => setOpen(null)}
          onPrev={open > 0 ? () => setOpen(open - 1) : undefined}
          onNext={open < items.length - 1 ? () => setOpen(open + 1) : undefined}
          onTags={replace}
        />
      )}
    </div>
  );
}

function Lightbox({ photo, onClose, onPrev, onNext, onTags }: { photo: PhotoDto; onClose(): void; onPrev?: () => void; onNext?: () => void; onTags(p: PhotoDto): void }) {
  const { t } = useTranslation(["coordination", "common"]);
  const project = useProject();
  const [tags, setTags] = useState(photo.tags.join(", "));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Another photo: its tags, no message (saving keeps the message).
  useEffect(() => {
    setTags(photo.tags.join(", "));
    setMsg(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo.key]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" && onPrev) onPrev();
      if (e.key === "ArrowRight" && onNext) onNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPrev, onNext]);

  async function save() {
    setMsg(null);
    try {
      const r = await api.setPhotoTags(
        project.id,
        photo.key,
        tags.split(",").map((x) => x.trim()).filter(Boolean),
      );
      onTags({ ...photo, tags: r.tags });
      setTags(r.tags.join(", "));
      setMsg({ ok: true, text: t("photos.tagsSaved") });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  return (
    <Dialog title={photo.title} onClose={onClose} wide>
      <img src={photo.url} alt={photo.title} style={{ width: "100%", maxHeight: "65vh", objectFit: "contain", background: "var(--surface-2)" }} data-testid="photo-large" />
      <div className="row wrap small" style={{ gap: 8, marginTop: 8 }}>
        <span className="badge info">{t(`photos.sources.${photo.source}`)}</span>
        <span>{formatDate(photo.takenAt)}</span>
        <span className="muted">{photo.locationName ?? t("photos.noLocation")}</span>
        {photo.subtitle && <span className="muted">{photo.subtitle}</span>}
        <div className="spacer" />
        <Link to={photo.link}>{t("photos.open")}</Link>
      </div>
      <label htmlFor="photo-tags" style={{ marginTop: 8 }}>
        {t("photos.tags")}
      </label>
      {photo.canTag ? (
        <div className="row wrap" style={{ gap: 8 }}>
          <input id="photo-tags" style={{ flex: 1, minWidth: 200 }} value={tags} placeholder={t("photos.tagsPlaceholder")} onChange={(e) => setTags(e.target.value)} />
          <button className="primary" onClick={() => void save()} data-testid="photo-tags-save">
            {t("photos.saveTags")}
          </button>
        </div>
      ) : (
        <p className="small">{photo.tags.join(", ") || "—"}</p>
      )}
      {msg && <p className={msg.ok ? "ok small" : "error"}>{msg.text}</p>}
      <div className="dialog-actions">
        <button disabled={!onPrev} onClick={onPrev}>
          ← {t("photos.previous")}
        </button>
        <button disabled={!onNext} onClick={onNext}>
          {t("photos.next")} →
        </button>
        <button onClick={onClose}>{t("photos.close")}</button>
      </div>
    </Dialog>
  );
}
