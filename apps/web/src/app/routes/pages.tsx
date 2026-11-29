/**
 * The app's pages, each its own chunk (#206 "Load time"): a direct URL downloads the shell and that
 * one page, not every page. While a page's chunk loads its skeleton shows (PageSkeleton). After the
 * first paint the most used pages are fetched in the background (prefetchCommonPages), so moving
 * to them later is instant.
 */
import { lazy, Suspense, type ComponentType } from "react";
import { PageSkeleton } from "../../shared/ui/Skeleton";

type Loader = () => Promise<Record<string, unknown>>;

const loaders = {
  account: () => import("../../features/auth/pages/Account"),
  invitation: () => import("../../features/auth/pages/AcceptInvitation"),
  about: () => import("../../features/about/AboutPage"),
  issues: () => import("../../features/coordination/pages/Issues"),
  photos: () => import("../../features/coordination/pages/Photos"),
  shareLink: () => import("../../features/documents/pages/ShareLinkPage"),
  coordination: () => import("../../features/coordination/pages/Coordination"),
  docs: () => import("../../features/documents/DocsPage"),
  deleted: () => import("../../features/documents/pages/Deleted"),
  pdfViewer: () => import("../../features/documents/pages/PdfViewer"),
  sheets: () => import("../../features/sheets/SheetsPage"),
  deliveryPlan: () => import("../../features/delivery-plan/DeliveryPlanPage"),
  docCompare: () => import("../../features/documents/pages/DocCompare"),
  oauth: () => import("../../features/integrations/pages/OAuthConsent"),
  opencde: () => import("../../features/integrations/pages/OpenCdeDocuments"),
  locations: () => import("../../features/project-settings/pages/Locations"),
  assets: () => import("../../features/assets/AssetsPage"),
  bridges: () => import("../../features/bridges/BridgesPage"),
  projectSettings: () => import("../../features/project-settings/pages/ProjectSettings"),
  projects: () => import("../../features/projects/pages/Projects"),
  reports: () => import("../../features/reports/pages/Reports"),
  spec: () => import("../../features/reports/pages/SpecAnalysis"),
  reviews: () => import("../../features/reviews/pages/Reviews"),
  projectToday: () => import("../../features/works/pages/ProjectToday"),
  today: () => import("../../features/works/pages/Today"),
  works: () => import("../../features/works/pages/Works"),
  worksHub: () => import("../../features/works/pages/WorksHub"),
  admin: () => import("../../features/admin/pages/Admin"),
  adminStatus: () => import("../../features/admin/pages/AdminStatus"),
  notifications: () => import("../layout/NotificationsPage"),
  open: () => import("../../viewers/OpenPage"),
  // The 3D viewer (That Open + three.js, most of the bundle) loads only when the model page opens.
  viewer: () => import("../../features/coordination/pages/Viewer"),
} satisfies Record<string, Loader>;

/** A page component of a lazily loaded file, shown with the page skeleton while it loads. */
function page<P extends object = Record<string, never>>(key: keyof typeof loaders, name: string): ComponentType<P> {
  const Lazy = lazy(() => (loaders[key] as Loader)().then((m) => ({ default: (m[name] ?? m.default) as ComponentType<object> })));
  function Page(props: P) {
    return (
      <Suspense fallback={<PageSkeleton />}>
        <Lazy {...(props as object)} />
      </Suspense>
    );
  }
  Page.displayName = `Page(${name})`;
  return Page;
}

export const AccountPage = page("account", "AccountPage");
export const AcceptInvitationPage = page("invitation", "AcceptInvitationPage");
export const AboutPage = page<{ signedIn: boolean }>("about", "AboutPage");
export const LicencesPage = page<{ signedIn: boolean }>("about", "LicencesPage");
export const IssuesPage = page("issues", "IssuesPage");
export const AssetsPage = page("assets", "AssetsPage");
export const BridgesPage = page("bridges", "BridgesPage");
export const PhotosPage = page("photos", "PhotosPage");
export const ShareLinkPage = page("shareLink", "ShareLinkPage");
export const CoordinationPage = page("coordination", "CoordinationPage");
export const DocsPage = page("docs", "DocsPage");
export const DeletedPage = page("deleted", "DeletedPage");
export const PdfViewerPage = page("pdfViewer", "PdfViewerPage");
export const SheetsPage = page("sheets", "SheetsPage");
export const DeliveryPlanPage = page("deliveryPlan", "DeliveryPlanPage");
export const DocComparePage = page("docCompare", "DocComparePage");
export const AfterLoginPage = page("oauth", "AfterLoginPage");
export const OAuthConsentPage = page("oauth", "OAuthConsentPage");
export const OpenCdeSelectPage = page("opencde", "OpenCdeSelectPage");
export const OpenCdeUploadPage = page("opencde", "OpenCdeUploadPage");
export const LocationsPage = page("locations", "LocationsPage");
export const ProjectSettingsPage = page("projectSettings", "ProjectSettingsPage");
export const ProjectsPage = page("projects", "ProjectsPage");
export const ReportsPage = page("reports", "ReportsPage");
export const SpecAnalysisPage = page("spec", "SpecAnalysisPage");
export const ReviewsPage = page("reviews", "ReviewsPage");
export const ProjectTodayPage = page("projectToday", "ProjectTodayPage");
export const TodayPage = page("today", "TodayPage");
export const WorksPage = page("works", "WorksPage");
export const WorksHub = page("worksHub", "WorksHub");
export const AdminPage = page("admin", "AdminPage");
export const ProjectStatusPage = page("adminStatus", "ProjectStatusPage");
export const NotificationsPage = page("notifications", "NotificationsPage");
export const OpenPage = page("open", "default");
export const ViewerPage = page("viewer", "ViewerPage");

/** The pages people open most (files, issues, works, Bugün, home): fetched when the browser is idle. */
const COMMON: (keyof typeof loaders)[] = ["docs", "projectToday", "issues", "works", "worksHub", "projects", "reviews", "today"];

let prefetched = false;

export function prefetchCommonPages(): void {
  if (prefetched || typeof window === "undefined") return;
  prefetched = true;
  // Data saver / 2G: leave the network to what the user asked for.
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || /2g/.test(conn?.effectiveType ?? "")) return;
  const run = () => {
    let i = 0;
    const next = () => {
      const key = COMMON[i++];
      if (!key) return;
      // One at a time, so a click on another page is not queued behind all of them.
      void loaders[key]()
        .catch(() => undefined)
        .then(next);
    };
    next();
  };
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (idle) idle(run, { timeout: 4000 });
  else window.setTimeout(run, 1500);
}
