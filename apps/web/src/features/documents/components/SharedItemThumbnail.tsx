/**
 * The small picture of a file on the page behind an external link (docs/features/DOCUMENT_SHARING.md#thumbnails):
 * asked for only once the row scrolls into view, two at a time, from POST /public/shares/thumbnail (the server
 * draws it; the file itself never reaches the browser for it). While it is being made: a placeholder, checked
 * again every few seconds for a minute; when there is none (a watermarked class, a type it does not draw): the
 * file type. Fixed small size, so the list does not move as pictures arrive.
 */
import { useEffect, useRef, useState } from "react";
import { shareThumbnailKind, splitExtension } from "@sitekeep/shared";
import { shareLinkApi } from "../../../shared/api/api-share";
import { FileTypeIcon } from "../../../shared/ui/Icon";

const POLL_MS = 4_000;
const POLL_TRIES = 15;

let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

type State = "idle" | "loading" | "image" | "preparing" | "icon";

export function SharedItemThumbnail({ token, password, itemId, name }: { token: string; password?: string; itemId: string; name: string }) {
  const wanted = shareThumbnailKind(name) !== null;
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<State>(wanted ? "idle" : "icon");
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!wanted || visible) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [wanted, visible]);

  useEffect(() => {
    if (!wanted || !visible) return;
    let alive = true;
    let url: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const check = async () => {
      try {
        const r = await slot(() => shareLinkApi.thumbnail(token, itemId, password));
        if (!alive) return;
        if (r instanceof Blob) {
          url = URL.createObjectURL(r);
          setSrc(url);
          setState("image");
        } else if (r === "pending" && tries++ < POLL_TRIES) {
          setState("preparing");
          timer = setTimeout(() => void check(), POLL_MS);
        } else setState("icon");
      } catch {
        if (alive) setState("icon");
      }
    };
    setState("loading");
    void check();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [wanted, visible, token, itemId, password]);

  return (
    <span ref={ref} className="share-item-thumb" data-testid="share-item-thumb" data-state={state} aria-hidden="true">
      {state === "image" && src ? (
        <img src={src} alt="" width={64} height={48} decoding="async" onError={() => setState("icon")} />
      ) : state === "icon" ? (
        <FileTypeIcon ext={splitExtension(name).extension} />
      ) : (
        <span className="skeleton share-item-thumb-skeleton" aria-busy={state !== "idle"} />
      )}
    </span>
  );
}
