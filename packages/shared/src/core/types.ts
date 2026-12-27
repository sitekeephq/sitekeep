import type { ProjectMenuState } from "./menu-access.js";
/** DTOs shared by the server, the web app and the MCP server. */
import type { PermissionLevel, SubjectType } from "../kernel/permissions.js";
import type { NamingStandard } from "../kernel/naming.js";
import type { ProjectModuleState } from "./module-state.js";
import type { CdeFileStatus } from "../documents/cde.js";
import type { FileExtractionDto } from "../documents/doc-columns.js";
import type { IssueFieldValue, TemplateIssueField } from "../platform/template-v2.js";

export type FolderState = "wip" | "shared" | "published" | "archived";

export const FOLDER_STATE_LABELS_TR: Record<FolderState, string> = {
  wip: "Çalışma",
  shared: "Paylaşılan",
  published: "Yayınlanan",
  archived: "Arşivlenen",
};

export interface UserDto {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  /**
   * Read-only auditor (docs/features/SECURITY_LOG.md#auditor): sees the security log, the Privacy
   * Centre and the audit log of every project, changes nothing; set by a system administrator.
   */
  isAuditor?: boolean;
  /**
   * May create projects without being a system administrator (docs/features/PROJECT_CREATORS.md);
   * set by a system administrator. Gives no Administration access. See mayCreateProjects().
   */
  canCreateProjects?: boolean;
  companyId: string | null;
  /** True until the user replaces the provisioned temporary password. */
  mustChangePassword?: boolean;
  /** Interface language from the profile (users.prefs.language); null = not chosen yet. */
  language?: string | null;
  /** Invited, has not accepted yet (no sign-in); listed for system administrators only. */
  pending?: boolean;
  /** Two-factor authentication is on (listed for system administrators only). */
  twoFactor?: boolean;
  /** Last successful sign-in, ISO time (listed for system administrators and auditors only); null = never. */
  lastLoginAt?: string | null;
}

/**
 * Who may create projects (POST /projects, the set-up wizard, a copy of a project): a system
 * administrator, or a user with the "can create projects" right (docs/features/PROJECT_CREATORS.md).
 */
export function mayCreateProjects(user: Pick<UserDto, "isAdmin" | "canCreateProjects"> | null | undefined): boolean {
  return !!user && (user.isAdmin || !!user.canCreateProjects);
}

/** Password we set when creating accounts for someone else; first login must replace it. */
export const PROVISION_PASSWORD = "1234567890";

export interface CompanyDto {
  id: string;
  name: string;
  /** Short code (2–8 upper-case letters/digits) used in numbers; null = derived from the name. */
  code: string | null;
  /** Postal address (multi-line) and e-mail, used as the recipient of official letters. */
  address?: string | null;
  email?: string | null;
  /**
   * System administrators' GET /companies only: the active projects the company is on
   * (docs/features/COMPANIES.md).
   */
  projects?: { id: string; code: string; name: string }[];
}

export interface ProjectDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  rootFolderId: string;
  createdAt: string;
  /** The caller is a project administrator. */
  isProjectAdmin?: boolean;
  /** Module switches (Proje Ayarları → Modüller); missing = every module on. */
  modules?: ProjectModuleState;
  /** Issue types of the project by category (from its template); missing = the built-in types. */
  issueTypes?: { category: string; types: string[] }[];
  /** Custom issue fields of the project (template or Proje Ayarları → Sorun Alanları), in order. */
  issueFields?: TemplateIssueField[];
  /** Dates, location and client given in the project set-up wizard. */
  details?: { startDate?: string; endDate?: string; location?: string; client?: string; csbProjectCode?: string };
  /** Closed after its close-out archive (read-only: no uploads or edits); docs/features/CLOSEOUT_ARCHIVE.md. */
  closedAt?: string | null;
  /** Menu entries hidden for and read-only to the caller (Proje Ayarları → Modüller, core/menu-access.ts). */
  menu?: ProjectMenuState;
}

export interface MemberDto {
  userId: string;
  email: string;
  name: string;
  companyId: string | null;
  companyName: string | null;
  isProjectAdmin: boolean;
  /** Project roles (teams) the member holds. */
  roleIds?: string[];
  /** Invited, has not accepted the invitation yet (cannot sign in). */
  pending?: boolean;
}

/**
 * How a folder gets its naming standard (#213): "inherit" = from the nearest ancestor that sets
 * one, else the project's container standard; "standard" = its own (namingStandardId); "none" =
 * no standard here and in the subfolders that inherit (no container standard either), as in
 * Forma where a standard is assigned per folder.
 */
export type FolderNamingMode = "inherit" | "none" | "standard";
export const FOLDER_NAMING_MODES: readonly FolderNamingMode[] = ["inherit", "none", "standard"];

export interface FolderDto {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  /** Free text shown in the "Açıklama" column. */
  description?: string | null;
  state: FolderState | null;
  /** Sub-status label, e.g. "Onay için" or "İş sonu" (project templates). */
  stateLabel?: string | null;
  namingStandardId: string | null;
  /** How the folder gets its naming standard (absent from servers before #213: "inherit"/"standard"). */
  namingMode?: FolderNamingMode;
  /** The caller's effective level on this folder. */
  myLevel?: PermissionLevel;
  canUpload?: boolean;
  /** True when the caller can see at least one real subfolder (tree chevron). */
  hasChildren?: boolean;
  /** ISO 19650 task team that owns this WIP folder (ISO-5); null = none set on this folder. */
  ownerTeamId?: string | null;
  /** Security class (ISO 19650-5, #279): effective code, its name, and the one set on this folder. */
  securityClass?: string;
  securityClassName?: string;
  securityClassOwn?: string | null;
}

export type DerivativeStatus = "none" | "pending" | "processing" | "ready" | "failed";

export interface IfcSummary {
  schema: string;
  projectName: string | null;
  elementCount: number;
  byClass: Record<string, number>;
  /** GlobalId of the IfcProject (BCF header files); missing for files converted before BCF support. */
  projectGuid?: string | null;
  /**
   * Translation Fragments applied on import (scene = (x, z, −y) + offset), read from the derivative
   * when a viewpoint without its own offset is exported to BCF; cached here.
   */
  sceneOffset?: [number, number, number];
  /**
   * Curve tessellation the viewer derivative was built with (web-ifc CIRCLE_SEGMENTS: straight
   * pieces per full circle). Missing: converted before 24.10.2026 with web-ifc's default of 12.
   */
  geometry?: {
    circleSegments: number;
    /**
     * Conversion fixes the derivative carries (GEOMETRY_REVISION on the server): 2 = winding repair
     * (web-ifc's inside-out extrusion walls), 3 = colours for unstyled elements (material, type
     * material or class). Missing: older, rebuilt in place when opened.
     */
    revision?: number;
  };
  /**
   * The model was converted to IFC from another format by a module (Connect: Revit .rvt) before the
   * viewer derivative was built (docs/features/MODEL_FORMATS.md). Missing for IFC uploads.
   */
  source?: {
    /** Source format, lower case extension ("rvt"). */
    format: string;
    /** Converter and its version ("rvt-rs 0.25.0"). */
    tool: string;
    /** Release of the authoring software the file was saved with ("2024"). */
    sourceVersion?: string | null;
    /**
     * Elements drawn as a box, as the converter counted them at conversion (Connect: record and turned boxes, also
     * floors whose outline was read); `geometry` is the better figure once there.
     */
    approximated?: number;
    /** Placeholder objects without geometry left out of the view (trees, people). */
    hidden?: number;
    /**
     * Support level of that release in the converter ("verified", "partial", "experimental"), or "incomplete"
     * when part of the file was too large to read.
     */
    support?: string | null;
    /** Wall time of the converter (Connect 0.10.0). */
    durationMs?: number;
    /** Highest resident memory of the converter in MB; null where the server cannot measure it (Connect 0.10.0). */
    peakMemoryMb?: number | null;
    /**
     * How the elements are drawn, per element from the element index (model/geometry.ts, the module's
     * `ModelFormat.geometry`): written when the model is built, or for older versions the first time the viewer or
     * the file drawer asks. Missing: not counted yet, or the module cannot tell.
     */
    geometry?: ModelGeometryQuality;
    /**
     * The model's 3D views in short (Revit, Connect 0.15.0): the view the viewer opens, where it comes from
     * ("publish": the first 3D view of the Publish Settings, "starting": the Starting View, "{3D}"), how many 3D
     * views there are and how many are published.
     */
    views?: { defaultView: string | null; defaultSource: "publish" | "starting" | "{3D}" | null; count: number; published: number };
    /** Storage key of the views file (GET /projects/:pid/versions/:vid/views); missing without one. */
    viewsKey?: string;
  };
  /** How long the last build of this derivative took (sitekeep-internal#322); missing on older derivatives. */
  conversion?: IfcConversionTiming;
  /**
   * How the viewer file (derivative) is stored. Missing: deflated Fragments as That Open writes them
   * (before 12.2026), served compressed on the fly. "br": raw Fragments compressed once with brotli at
   * conversion, served as is with Content-Encoding: br.
   */
  viewerFile?: ViewerFileFormat;
}

/**
 * Why an element of a converted model is drawn only approximately (Connect, Revit): "box" its bounding box,
 * "beam_box" a beam as its box along its line, "beam_section" a beam with a rectangle for its section, "wall_extent"
 * a wall whose ends, base or profile were not read. A module may send other codes; they show as "other".
 */
export const GEOMETRY_REASONS = ["box", "beam_box", "beam_section", "wall_extent"] as const;
export type GeometryReason = (typeof GEOMETRY_REASONS)[number];

/** Elements of a converted model by how they are drawn (IfcSummary.source.geometry). */
export interface ModelGeometryQuality {
  /** Drawn with their own shape. */
  exact: number;
  /** Drawn approximately (byReason adds up to this). */
  approximate: number;
  /** Without a body in the view (placeholders, void-only elements); not in the share. */
  hidden: number;
  /** Approximate elements by reason code (GEOMETRY_REASONS, or a module's own). */
  byReason: Record<string, number>;
}

/** GET /projects/:pid/versions/:vid/geometry: the approximate elements of a version for the viewer. */
export interface ModelGeometryDto {
  versionId: string;
  /** Null: not a converted model, or the module that converted it cannot tell (or is off). */
  quality: ModelGeometryQuality | null;
  /** GlobalId → reason code, approximate elements only. */
  elements: Record<string, string>;
}

/** Storage form of a viewer file (IfcSummary.viewerFile). */
export interface ViewerFileFormat {
  encoding: "br";
  /** Bytes of the raw Fragments model once decoded. */
  size: number;
}

/** Times of one derivative build (jobs/queue.ts ifcToFrag). */
export interface IfcConversionTiming {
  /** When it finished (ISO time). */
  at: string;
  /** Waiting in the job queue before it started; null when unknown. */
  queuedMs: number | null;
  /** A module's conversion to IFC (Revit), including reading the file from storage; null for IFC files and a kept IFC. */
  convertMs: number | null;
  /** IFC → viewer derivative and element index. */
  viewerMs: number;
  /** The whole job run, storage writes included (not the queue wait). */
  totalMs: number;
  /** Runs of the job (more than 1 after an automatic retry). */
  attempts: number;
  /** Highest resident memory of the module's converter in MB, when it reports it. */
  peakMemoryMb?: number;
  /** Worker threads of the viewer build: 2 = element index and viewer file at once (missing: 1). */
  threads?: number;
}

export interface FileVersionDto {
  id: string;
  fileId: string;
  version: number;
  size: number;
  sha256: string;
  uploadedBy: string;
  uploadedByName?: string;
  uploadedAt: string;
  comment: string | null;
  derivativeStatus: DerivativeStatus;
  derivativeError: string | null;
  ifcSummary: IfcSummary | null;
  /** A model a module converted (Revit .rvt) whose IFC is kept: downloadable at GET …/versions/:vid/ifc. */
  ifcAvailable?: boolean;
  /** ISO 19650 suitability code of this version ("S2"); null or missing: not set. */
  suitabilityCode?: string | null;
  /** ISO 19650 revision code of this version ("P01.02", "C01"); null or missing: not set. */
  revisionCode?: string | null;
  /**
   * ISO-12 (ISO 19650-1 §12.5): the published versions that replaced this one (an archive copy, or
   * a publication made superseded); missing when none. Single file reads only (GET …/files/:id).
   */
  supersededBy?: SupersessionLinkDto[];
  /** ISO-12: the archived versions this publication replaced; missing when none. */
  supersedes?: SupersessionLinkDto[];
}

/**
 * The other side of a supersession (ISO-12). `fileId`, `folderId` and `versionId` are null when the
 * caller cannot see that file (folder permissions, the task-team WIP rule, the trash): the name is
 * then shown without a link.
 */
export interface SupersessionLinkDto {
  fileId: string | null;
  folderId: string | null;
  versionId: string | null;
  name: string;
  version: number;
  revisionCode: string | null;
  suitabilityCode: string | null;
  /** When the supersession was recorded (the publication). */
  at: string;
}

export interface FileDto {
  id: string;
  folderId: string;
  name: string;
  /** Short free-text note shown next to the name ("Açıklama"); null when empty. */
  description: string | null;
  extension: string;
  currentVersion: number;
  attributes: Record<string, string>;
  createdAt: string;
  createdBy: string;
  latest: FileVersionDto;
  /** The document (information container) this file belongs to; review copies share it. */
  containerId?: string;
  /** Unique document code (from the name, when it follows the project's naming standard). */
  documentCode?: string | null;
  /** Status flag beside the folder state: returned, superseded, withdrawn (docs/features/CDE_STATES.md). */
  cdeStatus?: CdeFileStatus | null;
  /** Security class (ISO 19650-5, #279): effective code, its name, and the one set on this file. */
  securityClass?: string;
  securityClassName?: string;
  securityClassOwn?: string | null;
  /** Naming standard fields read from the name; only with `?include=nameFields` (#357). */
  nameFields?: Record<string, string> | null;
  /** Title block of the current version; only with `?include=antet` (#357), null when not read. */
  extraction?: FileExtractionDto | null;
  /** Name of the first uploader; only with `?include=creator` (#357). */
  createdByName?: string | null;
}

export interface GrantDto {
  folderId: string;
  subjectType: SubjectType;
  subjectId: string;
  subjectName?: string;
  level: PermissionLevel;
  inherited?: boolean;
}

export interface NamingStandardDto {
  id: string;
  projectId: string;
  definition: NamingStandard;
}

export type IssueStatus = "open" | "in_progress" | "in_review" | "closed";
export type IssuePriority = "low" | "normal" | "high" | "critical";

export const ISSUE_STATUS_LABELS_TR: Record<IssueStatus, string> = {
  open: "Açık",
  in_progress: "Devam Ediyor",
  in_review: "İncelemede",
  closed: "Kapalı",
};

export const ISSUE_PRIORITY_LABELS_TR: Record<IssuePriority, string> = {
  low: "Düşük",
  normal: "Normal",
  high: "Yüksek",
  critical: "Kritik",
};

/**
 * BCF-style viewpoint in viewer (scene) coordinates: metres, Y up. Exported to / imported from
 * BCF (IFC world coordinates, Z up) by packages/shared/src/bcf.ts; every field except camera
 * position / target / projection and fileVersionIds is optional, so older viewpoints stay valid.
 */
export interface IssueViewpoint {
  /** BCF viewpoint GUID; set by the server when missing (older viewpoints get a derived one on export). */
  guid?: string;
  camera: {
    position: [number, number, number];
    target: [number, number, number];
    projection: "perspective" | "orthographic";
    /** Camera up vector (scene axes). Missing = no roll (derived from +Y). */
    up?: Vec3;
    /** Perspective: vertical field of view in degrees. */
    fov?: number;
    /** Width / height of the view. */
    aspect?: number;
    /** Orthographic: visible height in metres (BCF ViewToWorldScale). */
    viewToWorldScale?: number;
  };
  /**
   * Frame of the coordinates: a point (x, y, z) of the IFC world is (x, z, −y) + sceneOffset in this
   * viewpoint. The viewer saves the offset Fragments moved its first model by (web-ifc
   * COORDINATE_TO_ORIGIN); BCF imports use [0, 0, 0]. Missing in viewpoints saved before BCF support.
   */
  sceneOffset?: Vec3;
  /** Model versions loaded when the viewpoint was taken. */
  fileVersionIds: string[];
  /** IFC GlobalIds of selected elements. */
  selection?: string[];
  snapshot?: string; // data URL (PNG/JPEG)
  /** Section planes and box (Kesit) active when the viewpoint was taken. Missing in older viewpoints. */
  sections?: ViewpointSections;
  /** Measurements (Ölçü) shown when the viewpoint was taken. Missing in older viewpoints. */
  measurements?: ViewpointMeasurement[];
  /** Hidden / isolated elements (BCF visibility). Missing = everything visible. */
  visibility?: ViewpointVisibility;
  /** Coloured elements (BCF coloring). */
  coloring?: ViewpointColoring[];
  /** Lines (BCF lines, scene coordinates); a line whose start equals its end is a point. */
  lines?: [Vec3, Vec3][];
  /** Imported BCF viewpoint without a camera: only the snapshot is meaningful, the camera is a placeholder. */
  snapshotOnly?: boolean;
}

/** BCF visibility: every element is `defaultVisible` except the listed GlobalIds. */
export interface ViewpointVisibility {
  defaultVisible: boolean;
  exceptions: string[];
  spacesVisible?: boolean;
  spaceBoundariesVisible?: boolean;
  openingsVisible?: boolean;
}

/** Elements drawn in one colour: "RRGGBB" or "AARRGGBB" (hex, upper case). */
export interface ViewpointColoring {
  color: string;
  guids: string[];
}

/** A point or direction in viewer (scene) coordinates: metres, Y up. */
export type Vec3 = [number, number, number];

/**
 * A section plane: a point on the plane and its normal (three.js clipping convention). The half
 * the normal points to stays visible, the other half is cut away. (BCF clipping planes point the
 * other way: an exporter negates the normal.)
 */
export interface ViewpointSectionPlane {
  origin: Vec3;
  normal: Vec3;
  /** false: kept in the list but switched off. */
  enabled?: boolean;
}

export interface ViewpointSections {
  planes: ViewpointSectionPlane[];
  /** Section box: only what is inside stays visible. */
  box?: { min: Vec3; max: Vec3 } | null;
}

/** One measurement saved with a viewpoint; value in m, m², ° or m³. */
export type ViewpointMeasurement =
  | { kind: "length"; points: [Vec3, Vec3]; value: number }
  | { kind: "area"; points: Vec3[]; value: number }
  | { kind: "angle"; points: [Vec3, Vec3, Vec3]; value: number }
  | { kind: "volume"; guids: string[]; value: number };

export interface IssuePin {
  position: [number, number, number];
  fileVersionId?: string;
  globalId?: string;
}

export interface IssuePhotoDto {
  id: string;
  mime: string;
  size: number;
  createdBy: string | null;
  createdAt: string;
}

export interface IssueDto {
  id: string;
  projectId: string;
  number: number;
  title: string;
  description: string | null;
  status: IssueStatus;
  priority: IssuePriority;
  type: string | null;
  assigneeUserId: string | null;
  /** Name of the assigned person (also when they are no longer a project member). */
  assigneeName?: string;
  /** Assigned to a company: with no person, every member of that company has it in Bugün → "Assigned to me". */
  assigneeCompanyId: string | null;
  /** Assigned project role: everyone with the role is responsible. */
  assigneeRoleId?: string | null;
  rootCause?: string | null;
  /** Values of the project's custom issue fields, by field name. */
  customFields?: Record<string, IssueFieldValue>;
  /** Followers; only on a single issue (detail, create, update). */
  watcherUserIds?: string[];
  dueDate: string | null;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
  viewpoint: IssueViewpoint | null;
  pin: IssuePin | null;
  /** BCF topic GUID (= id for issues created here; kept from the file for imported ones). */
  guid?: string;
  labels?: string[];
  stage?: string | null;
  referenceLinks?: string[];
  /** Viewpoints after the first one (BCF topics may have several); the list leaves out snapshots. */
  extraViewpointCount?: number;
  /** Set when the issue came from a .bcfzip import. */
  importedFrom?: IssueImportInfo | null;
}

/** Where an imported issue came from, with the BCF values that had no match here. */
export interface IssueImportInfo {
  source: "bcf";
  version: string;
  fileName?: string;
  importedAt: string;
  importedBy?: string;
  /** BCF ModifiedDate (or CreationDate) of the topic at the last import: decides update vs. conflict. */
  topicModified?: string;
  /** Original BCF values (authors and assignee as e-mail, status, type, priority, server id). */
  creationAuthor?: string;
  modifiedAuthor?: string;
  assignedTo?: string;
  topicStatus?: string;
  topicType?: string;
  priority?: string;
  serverAssignedId?: string;
  /** Header files of the topic (IFC models it refers to). */
  files?: { filename?: string; ifcProject?: string; reference?: string; date?: string; fileVersionId?: string | null }[];
  /** Document references (kept, not shown). */
  documentReferences?: { guid?: string; url?: string; description?: string }[];
}

export interface IssueCommentDto {
  id: string;
  issueId: string;
  authorId: string;
  authorName?: string;
  body: string;
  createdAt: string;
  /** BCF comment GUID. */
  guid?: string;
  /** BCF viewpoint the comment refers to. */
  viewpointGuid?: string | null;
  /** Original BCF author when it matched no project member. */
  importedAuthor?: string | null;
}

/** One viewpoint of an issue (primary first) for the issue detail and the viewer (?issue=…&vp=…). */
export interface IssueViewpointDto {
  guid: string;
  index: number;
  primary: boolean;
  viewpoint: IssueViewpoint;
}

export interface AuditEntryDto {
  id: number;
  projectId: string | null;
  userId: string | null;
  userName?: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: Record<string, unknown> | null;
  at: string;
  /** Client of the request (D-9): shown to project and system administrators only. */
  ip?: string | null;
  userAgent?: string | null;
  /**
   * The row had personal values (IP address, user agent, e-mail) that are gone: deleted after the
   * retention period, or erased for the person (docs/features/AUDIT_LOG.md#personal-data).
   */
  personalRemoved?: "retention" | "erased";
  /** Hash chain (docs/features/AUDIT_LOG.md); null on rows written before the chain started. */
  hash?: string | null;
  /** Name of the file or folder the row is about, when it still exists. */
  targetName?: string;
  /** Code of the row's project (system audit log). */
  projectCode?: string;
}

/** A page of the audit log, newest first; pass nextCursor as `cursor` for the next page. */
export interface AuditPageDto {
  entries: AuditEntryDto[];
  nextCursor: number | null;
}

/** Result of walking the audit hash chain (GET /admin/audit/verify, npm run audit:verify). */
export interface AuditVerifyDto {
  ok: boolean;
  /** Chained rows checked. */
  checked: number;
  /** Rows written before the chain started (no hash; not covered by the chain). */
  legacyRows: number;
  /** The newest chained row: record its hash elsewhere to anchor the chain. */
  head: { id: number; hash: string; at: string } | null;
  /**
   * Personal records (audit_personal) checked against their row's personal_hash; null when the
   * check ran without the installation's key (CLI without the secret key).
   */
  personalChecked: number | null;
  /**
   * The first row that breaks the chain. `personal_mismatch`: the row's personal record does not
   * match its personal_hash; `reseal_archive_mismatch`: an `audit.resealed` row's archive of old
   * hashes was changed; `truncation_mismatch`: the chain starts after a deleted row but no
   * retention truncation (checkpoint and chained `audit.truncated` row) accounts for it.
   */
  broken: {
    id: number;
    reason: "missing_hash" | "prev_mismatch" | "hash_mismatch" | "personal_mismatch" | "reseal_archive_mismatch" | "truncation_mismatch";
  } | null;
  /**
   * The chain starts after a retention truncation (docs/features/AUDIT_LOG.md#retention-and-truncation):
   * rows before `before` were deleted; the first row points to `removedHeadHash`.
   */
  truncated?: { id: number; before: string; removedHeadHash: string | null; newFirstId: number } | null;
}

export interface ApiError {
  error: string;
  message: string;
  details?: unknown;
}
