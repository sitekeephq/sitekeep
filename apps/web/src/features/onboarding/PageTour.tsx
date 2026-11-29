/**
 * "Sayfa turu" (#207 P3): a short tour of the current project page, started from the button next to the
 * breadcrumbs. It never navigates; Esc or "Kapat" ends it; finishing is remembered per user and page.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../../app/context/auth";
import { bubblePosition, PAGE_TOUR_EVENT, pageTourFor, pageTourStorageKey, type PageTourStep } from "./page-tours";
import { focusAnchor, focusRect, type Rect } from "./tour-geometry";

function visible(selector: string): HTMLElement | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

function resolve(step: PageTourStep): HTMLElement | null {
  for (const s of step.targets) {
    const el = visible(s);
    if (el) return el;
  }
  return null;
}

/** The button that starts the page tour (only on pages that have one). */
/** `compact`: the phone bar ("?" only, with an accessible name). */
export function PageTourButton({ section, compact }: { section: string; compact?: boolean }) {
  const { t } = useTranslation("onboarding");
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const steps = pageTourFor(section);
  useEffect(() => setOpen(false), [section]);
  // Only the wide button listens, so one tour starts when both are mounted.
  useEffect(() => {
    if (compact || !steps) return;
    const start = () => setOpen(true);
    window.addEventListener(PAGE_TOUR_EVENT, start);
    return () => window.removeEventListener(PAGE_TOUR_EVENT, start);
  }, [compact, steps]);
  if (!steps) return null;
  let done = false;
  try {
    done = !!user && localStorage.getItem(pageTourStorageKey(user.id, section)) === "done";
  } catch {
    done = false;
  }
  return (
    <>
      <button
        type="button"
        className={`ghost small page-tour-btn${compact ? " page-tour-btn-compact" : ""}`}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={compact ? (done ? t("pageTour.again") : t("pageTour.start")).replace(/^\?\s*/, "") : undefined}
        title={compact ? (done ? t("pageTour.again") : t("pageTour.start")).replace(/^\?\s*/, "") : undefined}
        data-testid="page-tour-start"
      >
        {compact ? "?" : done ? t("pageTour.again") : t("pageTour.start")}
      </button>
      {open && (
        <PageTour
          steps={steps}
          onClose={(finished) => {
            setOpen(false);
            if (finished && user)
              try {
                localStorage.setItem(pageTourStorageKey(user.id, section), "done");
              } catch {
                /* storage blocked: the tour is offered again */
              }
          }}
        />
      )}
    </>
  );
}

export function PageTour({ steps, onClose }: { steps: PageTourStep[]; onClose(finished: boolean): void }) {
  const { t } = useTranslation(["onboarding", "common"]);
  // Only the steps whose target is on the page, resolved once when the tour starts.
  const [list] = useState(() => steps.map((s) => ({ step: s, el: resolve(s) })).filter((x): x is { step: PageTourStep; el: HTMLElement } => !!x.el));
  const [index, setIndex] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [box, setBox] = useState<Rect | null>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const current = list[index];
  // The page may have re-rendered the element since the tour started: look it up again then.
  const target = useCallback(() => (current ? (current.el.isConnected ? current.el : (resolve(current.step) ?? current.el)) : null), [current]);

  const place = useCallback(() => {
    const el = target();
    if (!el || !bubble.current) return;
    // A long list is highlighted by its first rows, inside the screen (#289 T4).
    const r = focusRect(el);
    setBox(r);
    const b = bubble.current.getBoundingClientRect();
    setPos(bubblePosition(r, { width: b.width, height: b.height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [target]);

  useLayoutEffect(() => {
    const el = target();
    if (el) focusAnchor(el).scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [target]);
  useLayoutEffect(() => {
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [place]);
  useEffect(() => {
    bubble.current?.querySelector<HTMLButtonElement>("button.primary")?.focus();
  }, [index]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!current) {
    return (
      <div className="page-tour-bubble" role="dialog" aria-label={t("pageTour.label")} style={{ right: 16, bottom: 16 }}>
        <p style={{ margin: 0 }}>{t("pageTour.nothing")}</p>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="primary small" onClick={() => onClose(false)}>
            {t("common:actions.close")}
          </button>
        </div>
      </div>
    );
  }
  const last = index === list.length - 1;
  return (
    <>
      {box && <div className="page-tour-ring" aria-hidden="true" style={{ top: box.top - 4, left: box.left - 4, width: box.width + 8, height: box.height + 8 }} />}
      <div
        ref={bubble}
        className="page-tour-bubble"
        role="dialog"
        aria-modal="false"
        aria-labelledby="page-tour-title"
        aria-describedby="page-tour-body"
        data-testid="page-tour"
        style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden", top: 0, left: 0 }}
      >
        <div className="muted small">{t("pageTour.progress", { n: index + 1, total: list.length })}</div>
        <strong id="page-tour-title">{t(current.step.titleKey as never)}</strong>
        <p id="page-tour-body" style={{ margin: "4px 0 8px" }}>
          {t(current.step.bodyKey as never)}
        </p>
        <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
          <button className="ghost small" onClick={() => onClose(false)}>
            {t("common:actions.close")}
          </button>
          {index > 0 && (
            <button className="small" onClick={() => setIndex((i) => i - 1)}>
              {t("pageTour.back")}
            </button>
          )}
          <button className="primary small" onClick={() => (last ? onClose(true) : setIndex((i) => i + 1))}>
            {last ? t("pageTour.done") : t("pageTour.next")}
          </button>
        </div>
      </div>
    </>
  );
}
