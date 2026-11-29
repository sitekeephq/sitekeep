/**
 * Automatic review start rules (#213, Forma "Review auto-triggers"): a rule watches folders and
 * starts a review with a review template when files arrive in them (upload, new version, copy,
 * move). Shared by the server (matching, titles) and the web app (preview, folder picker).
 */

/** What brings a file version into a rule's folder. */
export type AutoReviewEvent = "upload" | "version" | "copy" | "move";
export const AUTO_REVIEW_EVENTS: readonly AutoReviewEvent[] = ["upload", "version", "copy", "move"];

/** Who starts the review: the person whose upload / copy / move triggered it, or the rule's owner. */
export type AutoReviewInitiator = "uploader" | "owner";

/**
 * Files of one rule that arrive within this many seconds of the first one go into one review
 * (one review per rule and initiator), not one review per file.
 */
export const AUTO_REVIEW_BATCH_SECONDS = 60;

export interface AutoReviewRuleDto {
  id: string;
  projectId: string;
  name: string;
  enabled: boolean;
  /** Folders the rule watches. */
  folderIds: string[];
  /** Also files arriving in subfolders of those folders. */
  includeSubfolders: boolean;
  events: AutoReviewEvent[];
  templateId: string;
  templateName?: string | null;
  /** Review title with placeholders ({discipline}, {file}, {folder}, {date}, {count}, {rule}, naming fields). */
  titlePattern: string | null;
  initiator: AutoReviewInitiator;
  ownerId: string;
  ownerName?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Last runs (newest first), for the settings list. */
  lastRun?: AutoReviewRunDto | null;
}

export type AutoReviewItemStatus = "pending" | "started" | "denied" | "failed" | "skipped";

export interface AutoReviewRunDto {
  at: string;
  status: AutoReviewItemStatus;
  files: number;
  reviewId: string | null;
  error: string | null;
}

export interface AutoReviewRuleInput {
  name: string;
  enabled?: boolean;
  folderIds: string[];
  includeSubfolders?: boolean;
  events: AutoReviewEvent[];
  templateId: string;
  titlePattern?: string | null;
  initiator?: AutoReviewInitiator;
}

/** "Which folders / files would trigger" (rule test). */
export interface AutoReviewTestDto {
  folders: { id: string; path: string; direct: boolean }[];
  /** Live files already in those folders (a sample: what a new version of them would bring in). */
  files: { id: string; name: string; folderPath: string }[];
  filesTotal: number;
  /** Title the rule would give a review of the first sample file. */
  sampleTitle: string | null;
  problems: string[];
}

/** Values the title pattern can use. */
export interface AutoReviewTitleValues {
  /** File names in the review (the first one is shown, with "+N"). */
  files: string[];
  /** Folder path or name of the first file. */
  folder: string;
  date: Date;
  rule: string;
  /** Naming standard field values of the first file (e.g. {Disiplin}). */
  fields?: Readonly<Record<string, string | undefined>>;
}

const DISCIPLINE_FIELDS = ["discipline", "disiplin", "role", "rol"];

/** dd.mm.yyyy, the form review titles use elsewhere. */
function dateText(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/**
 * The review title of a rule. Unknown or empty placeholders are dropped (with the separator
 * left next to them), so "{discipline} Onay - Otomatik" on a file without a discipline field
 * reads "Onay - Otomatik".
 */
export function renderAutoReviewTitle(pattern: string, v: AutoReviewTitleValues): string {
  const fields = v.fields ?? {};
  const lower = new Map(Object.entries(fields).map(([k, val]) => [k.toLocaleLowerCase("tr"), val] as const));
  const discipline = DISCIPLINE_FIELDS.map((k) => lower.get(k)).find((x) => x?.trim()) ?? "";
  const first = v.files[0] ?? "";
  const builtins: Record<string, string> = {
    file: v.files.length > 1 ? `${first} +${v.files.length - 1}` : first,
    folder: v.folder,
    date: dateText(v.date),
    count: String(v.files.length),
    rule: v.rule,
    discipline,
  };
  const text = pattern.replace(/\{([^{}]+)\}/g, (_, raw: string) => {
    const name = raw.trim();
    const key = name.toLocaleLowerCase("tr");
    if (key in builtins) return builtins[key]!;
    return (fields[name] ?? lower.get(key) ?? "").trim();
  });
  return text
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s\-–_/|:]+/, "")
    .replace(/[\s\-–_/|:]+$/, "")
    .trim();
}

/**
 * Folder path pattern: "/"-separated folder names from the project root, `*` = any text inside
 * one name, `**` = any number of folders. Case-insensitive. Example:
 * "** /01-Paylaşılan (Shared for Review)/02_HAT/**" (without the space).
 */
export function folderPathMatcher(pattern: string): (path: string) => boolean {
  const segs = pattern
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  // Case-insensitive in Turkish and English alike ("REVIEW" / "review", "İ" / "i", "I" / "ı").
  const fold = (x: string) => x.toLocaleLowerCase("tr").replace(/ı/g, "i");
  const res = segs.map((s) =>
    s === "**"
      ? null
      : new RegExp(`^${fold(s).split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "u"),
  );
  return (path: string) => {
    const parts = path
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean)
      .map(fold);
    const memo = new Map<string, boolean>();
    const go = (i: number, j: number): boolean => {
      const k = `${i}:${j}`;
      const hit = memo.get(k);
      if (hit !== undefined) return hit;
      let ok: boolean;
      if (i === res.length) ok = j === parts.length;
      else if (res[i] === null) ok = go(i + 1, j) || (j < parts.length && go(i, j + 1));
      else ok = j < parts.length && res[i]!.test(parts[j]!) && go(i + 1, j + 1);
      memo.set(k, ok);
      return ok;
    };
    return segs.length > 0 && go(0, 0);
  };
}
