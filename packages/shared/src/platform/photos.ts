/**
 * Fotoğraflar (#207): one gallery of the project's photos — issue photos, image files in the
 * document store and form photos (when the Field module is on) — with date, location and tags.
 */
export const PHOTO_SOURCES = ["issue", "file", "form"] as const;
export type PhotoSource = (typeof PHOTO_SOURCES)[number];

export interface PhotoDto {
  /** "issue:<photo id>", "file:<file id>" or "form:<attachment id>": the key tags are stored under. */
  key: string;
  source: PhotoSource;
  /** Issue number and title, the file name, or the form number and template. */
  title: string;
  /** Folder path of a file, or the form item the photo answers. */
  subtitle: string | null;
  /** When the photo was taken or added (ISO). */
  takenAt: string;
  locationId: string | null;
  locationName: string | null;
  tags: string[];
  /** Image address (same-origin API). */
  url: string;
  /** Page of the record the photo belongs to. */
  link: string;
  /** The caller may change the tags. */
  canTag: boolean;
}

export interface PhotoListDto {
  items: PhotoDto[];
  /** Every tag used in the project (for the filter). */
  tags: string[];
  /** Locations the photos have. */
  locations: { id: string; name: string }[];
  /** More photos match than were returned. */
  truncated: boolean;
}

/** A tag as stored: trimmed, inner spaces folded, at most 40 characters. */
export function normalizePhotoTag(tag: string): string {
  return tag.trim().replace(/\s+/g, " ").slice(0, 40);
}

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif"]);

/** Image files the gallery shows (by extension). */
export function isImageFileName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}
