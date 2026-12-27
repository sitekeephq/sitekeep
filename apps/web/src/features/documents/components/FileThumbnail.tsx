/**
 * The picture the server draws of a model or a drawing (docs/features/VIEWERS.md#file-thumbnails), for file
 * cards: the share dialog's previews and the file drawer. GET …/versions/:vid/thumbnail answers the picture,
 * 202 while it is being made (the first ask queues it for a version stored before thumbnails existed), or
 * 404 when there is none; the card then keeps the file type.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fileThumbnailKind } from "@sitekeep/shared";
import { viewersApi } from "../../../shared/api/api-viewers";

/** While the picture is being made: check every 4 s, for a minute. */
const POLL_MS = 4_000;
const POLL_TRIES = 15;

export type ServerThumb = { state: "loading" } | { state: "image"; src: string } | { state: "preparing" } | { state: "none" };

/** The server's picture of a version; "none" at once for files it draws none of. */
export function useServerThumbnail(projectId: string, versionId: string, name: string): ServerThumb {
  const wanted = fileThumbnailKind(name) !== null;
  const [thumb, setThumb] = useState<ServerThumb>(() => (wanted ? { state: "loading" } : { state: "none" }));
  useEffect(() => {
    if (!wanted) {
      setThumb({ state: "none" });
      return;
    }
    let alive = true;
    let url: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    setThumb({ state: "loading" });
    const check = async () => {
      try {
        const res = await viewersApi.thumbnail(projectId, versionId);
        if (!alive) return;
        if (res.status === 200) {
          url = URL.createObjectURL(await res.blob());
          if (alive) setThumb({ state: "image", src: url });
          else URL.revokeObjectURL(url);
          return;
        }
        if (res.status === 202 && tries++ < POLL_TRIES) {
          setThumb({ state: "preparing" });
          timer = setTimeout(() => void check(), POLL_MS);
          return;
        }
        setThumb({ state: "none" });
      } catch {
        if (alive) setThumb({ state: "none" });
      }
    };
    void check();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, versionId, wanted]);
  return thumb;
}

/** The picture in the file drawer; nothing while there is none. */
export function FileThumbnail({ projectId, versionId, name }: { projectId: string; versionId: string; name: string }) {
  const { t } = useTranslation("documents");
  const thumb = useServerThumbnail(projectId, versionId, name);
  if (thumb.state !== "image") return null;
  const kind = fileThumbnailKind(name);
  return (
    <figure className={`file-thumb file-thumb-${kind}`} data-testid="file-thumbnail">
      <img src={thumb.src} alt={t(kind === "model" ? "drawer.thumbnail.model" : "drawer.thumbnail.drawing", { name })} />
    </figure>
  );
}
