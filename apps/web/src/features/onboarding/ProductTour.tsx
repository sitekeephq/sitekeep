import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/context/auth";
import { useProject } from "../../app/context/project";
import { PHONE_QUERY } from "../works/record-cards";
import { focusAnchor, focusRect, placeBubble, type Rect } from "./tour-geometry";
import {
  buildTourSteps,
  dropTourStep,
  markTourClosed,
  markTourDone,
  scrollTourTarget,
  shouldAutoStartTour,
  TOUR_MENU_EVENT,
  TOUR_QUERY,
  TOUR_START_EVENT,
  visibleTourTarget,
  type TourRoute,
  type TourStep,
} from "./tour";
import { findTourModel } from "./tour-model";

const PAD = 8;
/** How long a step waits for its target (a page loading) before it is left out or shown mid-screen. */
const TARGET_TRIES = 120;
/** The step's own target gets this long (its data loading) before the fallback is used. */
const FALLBACK_AFTER = 30;
/** How long the viewer step waits for the model to load. */
const READY_TRIES = 600;
const TICK_MS = 50;

type Box = Rect;

/** Menu label of each page the tour visits (shell namespace). */
const ROUTE_LABEL: Record<TourRoute, "shell:projectNav.items.today" | "shell:projectNav.items.files" | "shell:projectNav.items.viewer"> = {
  today: "shell:projectNav.items.today",
  files: "shell:projectNav.items.files",
  viewer: "shell:projectNav.items.viewer",
};

function setTourMenu(open: boolean) {
  window.dispatchEvent(new CustomEvent(TOUR_MENU_EVENT, { detail: open }));
}

/** The highlight: never larger than the screen; a list by its first rows (#289 T4). */
function measure(el: HTMLElement): Box {
  return focusRect(el, PAD);
}

function resolveTarget(step: TourStep): HTMLElement | null {
  return visibleTourTarget(step.target) ?? (step.fallback ? visibleTourTarget(step.fallback) : null);
}

/** The project menu entries shown to this person (their `to` values). */
function menuEntries(): Set<string> {
  return new Set(
    Array.from(document.querySelectorAll<HTMLElement>(".sidenav [data-tour^='nav-']"))
      .map((el) => el.dataset.tour!.slice(4))
      .filter(Boolean),
  );
}

/** Whether the address is where the step must be: the exact address when it has one, else its page. */
function atStep(step: TourStep, pid: string, pathname: string, search: string, section: string): boolean {
  if (!step.href) return !step.route || section === step.route;
  const [path, query] = step.href.split("?");
  if (pathname.replace(/\/$/, "") !== `/projects/${pid}/${path}`) return false;
  const have = new URLSearchParams(search);
  for (const [k, v] of new URLSearchParams(query ?? "")) if (have.get(k) !== v) return false;
  return true;
}

export function ProductTour() {
  const { t } = useTranslation(["onboarding", "common", "shell"]);
  const { pid } = useParams();
  const project = useProject();
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const forced = params.get(TOUR_QUERY) === "1";
  const blocked = !!user?.mustChangePassword;
  const [steps, setSteps] = useState<TourStep[]>([]);
  const [index, setIndex] = useState<number | null>(null);
  // A tour started on another page waits for "Next" before it moves the person there (#289 T2).
  const [ack, setAck] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE_QUERY).matches);
  const indexRef = useRef(index);
  indexRef.current = index;
  const startToken = useRef(0);

  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const onChange = () => setPhone(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  /** Builds the steps for this project (the model's folders, the modules in the menu), then shows the first. */
  const begin = useCallback(async () => {
    const token = ++startToken.current;
    const menu = menuEntries();
    const model = await findTourModel(project.id, project.rootFolderId).catch(() => null);
    if (token !== startToken.current) return;
    setSteps(buildTourSteps({ model, menu }));
    setAck(false);
    setBox(null);
    setIndex(0);
  }, [project.id, project.rootFolderId]);

  useEffect(() => {
    if (!pid || blocked) return;
    if (forced || (indexRef.current === null && shouldAutoStartTour())) void begin();
  }, [pid, forced, blocked, begin]);

  useEffect(() => {
    const start = () => void begin();
    window.addEventListener(TOUR_START_EVENT, start);
    return () => window.removeEventListener(TOUR_START_EVENT, start);
  }, [begin]);

  const step: TourStep | null = index !== null ? (steps[index] ?? null) : null;
  const section = location.pathname.split("/")[3] ?? "";

  /** `completed`: the last step's Bitir. Esc and Atla close the tour without completing it (#289 T9). */
  const close = useCallback(
    (completed: boolean) => {
      startToken.current++;
      if (completed) markTourDone();
      else markTourClosed();
      setTourMenu(false);
      setIndex(null);
      setBox(null);
      setWaiting(false);
      if (params.get(TOUR_QUERY) === "1") {
        setParams(
          (p) => {
            p.delete(TOUR_QUERY);
            return p;
          },
          { replace: true },
        );
      }
    },
    [params, setParams],
  );

  const go = useCallback(
    (next: number) => {
      if (next >= steps.length) close(true);
      else if (next < 0) close(false);
      else {
        setAck(true);
        setIndex(next);
      }
    },
    [close, steps.length],
  );

  /** The step's target did not appear: leave it (and its group) out; the counter follows (#289 T1). */
  const drop = useCallback(
    (at: number) => {
      const next = dropTourStep(steps, at);
      if (next.index >= next.steps.length) {
        close(true);
        return;
      }
      setSteps(next.steps);
      setIndex(next.index);
    },
    [steps, close],
  );

  // Go where the step is (after the first Next when the tour started elsewhere).
  useEffect(() => {
    if (!step || !pid || !ack) return;
    if (atStep(step, pid, location.pathname, location.search, section)) return;
    navigate(`/projects/${pid}/${step.href ?? step.route}`);
  }, [step, ack, pid, section, location.pathname, location.search, navigate]);

  useEffect(() => {
    if (!step || index === null) return;
    let cancelled = false;
    let tries = 0;
    let readyTries = 0;
    let target: HTMLElement | null = null;
    let timer = 0;
    const onTargetClick = () => {
      if (!cancelled) go(index + 1);
    };
    const tick = () => {
      if (cancelled) return;
      setTourMenu(!!step.openNav);
      // On the way to the step's page (navigation pending): wait without counting.
      const there = !ack || !pid || atStep(step, pid, window.location.pathname, window.location.search, window.location.pathname.split("/")[3] ?? "");
      const el = visibleTourTarget(step.target) ?? (step.fallback && tries >= FALLBACK_AFTER ? visibleTourTarget(step.fallback) : null);
      if (el) {
        scrollTourTarget(focusAnchor(el) as HTMLElement, step.scroll);
        setBox(measure(el));
        if (step.ready && !document.querySelector(step.ready) && readyTries < READY_TRIES) {
          readyTries += 1;
          setWaiting(true);
          timer = window.setTimeout(tick, TICK_MS);
          return;
        }
        setWaiting(false);
        if (step.click && !target) {
          target = el;
          el.addEventListener("click", onTargetClick);
        }
        return;
      }
      if (there) tries += 1;
      if (tries < TARGET_TRIES) timer = window.setTimeout(tick, TICK_MS);
      else if (step.optional) drop(index);
      else setBox(null);
    };
    timer = window.setTimeout(tick, 30);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      target?.removeEventListener("click", onTargetClick);
    };
  }, [step, section, phone, index, ack, pid, go, drop]);

  useEffect(() => {
    if (!step) return;
    const onResize = () => {
      const el = resolveTarget(step);
      setBox(el ? measure(el) : null);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [step]);

  useEffect(() => {
    if (index === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(false);
      } else if (e.key === "Enter" || e.key === "ArrowRight") {
        e.preventDefault();
        go(index + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, close, go]);

  useEffect(() => () => setTourMenu(false), []);

  // The card is measured after it renders, then put beside the highlight (#289 T4).
  const card = useRef<HTMLDivElement>(null);
  const [cardPos, setCardPos] = useState<CSSProperties | null>(null);
  const [cardSpan, setCardSpan] = useState<{ top: number; bottom: number } | null>(null);
  const measured = box ?? { top: window.innerHeight / 2 - 40, left: 24, width: window.innerWidth - 48, height: 80 };
  const sideNav = !!step?.openNav && !phone;
  useLayoutEffect(() => {
    if (!card.current || index === null) return;
    const size = card.current.getBoundingClientRect();
    const next = cardStyle(measured, { width: size.width, height: size.height }, phone, sideNav);
    setCardPos((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    const top = typeof next.top === "number" ? next.top : window.innerHeight - Number(next.bottom ?? 0) - size.height;
    setCardSpan((prev) => (prev && prev.top === top && prev.bottom === top + size.height ? prev : { top, bottom: top + size.height }));
    // Deps: the hole's numbers, not the object (a new one each render).
  }, [measured.top, measured.left, measured.width, measured.height, phone, sideNav, index, ack, waiting]);
  // Phone: the card spans the screen; a tall highlight is cut where the card starts, so the card never sits on it.
  const hole = phone && cardSpan ? clipBehindCard(measured, cardSpan) : measured;

  if (!step || index === null) return null;
  const n = index + 1;
  const last = n === steps.length;
  const elsewhere = !ack && !!step.route && !atStep(step, pid ?? "", location.pathname, location.search, section);

  return (
    <div className="tour">
      <div className="tour-dim" style={{ top: 0, left: 0, right: 0, height: hole.top }} />
      <div className="tour-dim" style={{ top: hole.top + hole.height, left: 0, right: 0, bottom: 0 }} />
      <div className="tour-dim" style={{ top: hole.top, left: 0, width: hole.left, height: hole.height }} />
      <div className="tour-dim" style={{ top: hole.top, left: hole.left + hole.width, right: 0, height: hole.height }} />
      <div className="tour-ring" style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }} />
      <div
        ref={card}
        className={`tour-card${phone ? " tour-card-phone" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("tour.label")}
        data-testid="product-tour"
        data-step={step.id}
        style={cardPos ?? { top: 0, left: 0, visibility: "hidden" }}
      >
        <p className="muted small" style={{ margin: 0 }} data-testid="product-tour-progress">
          {t("tour.progress", { current: n, total: steps.length })}
        </p>
        <h2 id="tour-title" style={{ margin: "4px 0 8px" }}>
          {t(step.titleKey, step.values)}
        </h2>
        <p style={{ margin: "0 0 14px" }}>{t(step.bodyKey, step.values)}</p>
        {waiting && (
          <p className="muted small" style={{ margin: "-6px 0 14px" }} role="status" data-testid="product-tour-loading">
            {t("tour.loadingModel")}
          </p>
        )}
        {elsewhere && step.route && (
          <p className="muted small" style={{ margin: "-6px 0 14px" }} role="note" data-testid="product-tour-navigate-note">
            {t("tour.navigateNote", { page: t(ROUTE_LABEL[step.route]) })}
          </p>
        )}
        <div className="row wrap">
          <button type="button" onClick={() => close(false)}>
            {t("tour.actions.skip")}
          </button>
          <div className="spacer" />
          {index > 0 && (
            <button type="button" onClick={() => go(index - 1)}>
              {t("common:actions.back")}
            </button>
          )}
          <button type="button" className="primary" onClick={() => go(index + 1)}>
            {last ? t("tour.actions.finish") : t("common:actions.next")}
          </button>
        </div>
      </div>
    </div>
  );
}

function clipBehindCard(hole: Box, card: { top: number; bottom: number }): Box {
  const gap = 8;
  const bottom = hole.top + hole.height;
  if (card.top >= bottom || card.bottom <= hole.top) return hole;
  if (card.top > hole.top) return { ...hole, height: Math.max(24, card.top - gap - hole.top) };
  const top = Math.min(bottom - 24, card.bottom + gap);
  return { ...hole, top, height: bottom - top };
}

/**
 * Desktop: beside the highlight (a menu entry: to its right, over the page and not over the menu). Phone: the
 * card spans the screen and goes to the top or the bottom, whichever is farther from the highlight.
 */
function cardStyle(hole: Box, size: { width: number; height: number }, phone: boolean, sideNav: boolean): CSSProperties {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  if (phone) {
    const above = hole.top;
    const below = viewport.height - (hole.top + hole.height);
    return below >= above ? { bottom: 12 } : { top: 12 };
  }
  const prefer = sideNav ? (["right", "below", "above", "left"] as const) : (["below", "above", "right", "left"] as const);
  return placeBubble(hole, size, viewport, prefer);
}
