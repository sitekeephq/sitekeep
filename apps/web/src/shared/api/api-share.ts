/** External document links and external transmittals (docs/features/DOCUMENT_SHARING.md). */
import type { ShareViewerKind } from "@sitekeep/shared";
import { currentLanguage } from "../../i18n";
import { del, get, post, put } from "./client";

export interface SharingSettingsDto {
  externalLinksEnabled: boolean;
  maxDays: number;
  /** Links are in use right now (switch on and "all external connections" not turned off). */
  active: boolean;
}

export interface ShareLinkDto {
  id: string;
  groupId: string | null;
  /** The Works transmittal record the external send is filed under (#207). */
  work: { id: string; number: string; title: string } | null;
  kind: "link" | "transmittal";
  title: string;
  recipientName: string | null;
  recipientEmail: string | null;
  status: "active" | "expired" | "revoked";
  hasPassword: boolean;
  expiresAt: string;
  createdAt: string;
  createdByName: string | null;
  mailed: boolean;
  seenCount: number;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  downloadCount: number;
  lastDownloadAt: string | null;
  items: { versionId: string; name: string; version: number }[];
}

export interface CreateShareInput {
  versionIds: string[];
  title: string;
  message?: string;
  expiresInDays?: number;
  password?: string;
  recipients?: { name: string; email?: string }[];
  sendMail?: boolean;
  /** External transmittal: file it under this Works transmittal record. */
  workId?: string;
}

export interface CreatedShare {
  groupId: string | null;
  expiresAt: string;
  links: { id: string; recipientName: string | null; recipientEmail: string | null; url: string; mailed: boolean }[];
}

export const shareApi = {
  settings: () => get<SharingSettingsDto>("/sharing/settings"),
  list: (projectId: string) => get<ShareLinkDto[]>(`/projects/${projectId}/shares`),
  /** External sends of one Works transmittal record. */
  listForWork: (projectId: string, workId: string) => get<ShareLinkDto[]>(`/projects/${projectId}/shares?workId=${workId}`),
  /** Works transmittal records the versions are attached to. */
  transmittalRecords: (projectId: string, versionIds: string[]) =>
    get<{ id: string; number: string; title: string }[]>(`/projects/${projectId}/shares/transmittal-records?versionIds=${versionIds.join(",")}`),
  create: (projectId: string, input: CreateShareInput) => post<CreatedShare>(`/projects/${projectId}/shares`, input),
  revoke: (projectId: string, id: string) => del(`/projects/${projectId}/shares/${id}`),
  adminSettings: () => get<Omit<SharingSettingsDto, "active">>("/admin/sharing"),
  updateAdminSettings: (body: { externalLinksEnabled?: boolean; maxDays?: number }) =>
    put<Omit<SharingSettingsDto, "active">>("/admin/sharing", body),
};

export interface PublicShareDto {
  passwordRequired: boolean;
  title?: string;
  message?: string | null;
  recipient?: string | null;
  project?: string;
  sender?: string | null;
  expiresAt?: string;
  /** `view`: what View opens (the server knows the model formats); missing from older servers. */
  items?: { id: string; name: string; version: number; size: number; view?: ShareViewerKind | null }[];
}

/** Whether a shared file can be viewed in the browser (POST /public/shares/preview). */
export interface SharePreviewDto {
  /**
   * ready: `url` gives the PDF or image (single use, 60 s), or the model's or drawing's viewer data (a view
   * session of 15 minutes); pending: being prepared; none: download it.
   */
  status: "ready" | "pending" | "none";
  kind: "pdf" | "image" | "model" | "drawing" | null;
  url?: string;
  /** Model: the Revit views list. */
  viewsUrl?: string;
  /** Drawing: model space only. */
  modelSpaceUrl?: string;
  /** Drawing: layers whose wipeouts are drawn below the rest. */
  wipeoutBelow?: string[];
  expiresAt?: string;
  /** none because the security class asks for a watermark (a 3D or 2D view cannot carry one). */
  reason?: "watermark";
}

export class ShareError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The public page's calls: no session, and a 401 here is a wrong password, not a signed-out user. */
async function publicCall<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method: "POST",
    credentials: "omit",
    headers: { "content-type": "application/json", "accept-language": currentLanguage() },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw new ShareError(res.status, (data as { message?: string } | null)?.message ?? `HTTP ${res.status}`);
  return data as T;
}

export const shareLinkApi = {
  open: (token: string, password?: string) => publicCall<PublicShareDto>("/public/shares/open", { token, password }),
  ticket: (token: string, itemId: string, password?: string) =>
    publicCall<{ url: string }>("/public/shares/ticket", { token, itemId, password }),
  preview: (token: string, itemId: string, password?: string) =>
    publicCall<SharePreviewDto>("/public/shares/preview", { token, itemId, password }),
  /**
   * An item's small picture (POST /public/shares/thumbnail; the token stays in the body): the image, "pending"
   * while it is being made, or null when there is none. Never counted as opened or downloaded.
   */
  async thumbnail(token: string, itemId: string, password?: string): Promise<Blob | "pending" | null> {
    const res = await fetch("/api/v1/public/shares/thumbnail", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, itemId, password }),
    });
    if (res.status === 202) return "pending";
    if (!res.ok) return null;
    return res.blob();
  },
  /** The bytes behind a view address (fetched once: the address is single-use). */
  async viewBytes(url: string): Promise<Uint8Array> {
    const res = await fetch(url, { credentials: "omit", cache: "no-store" });
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        message = ((await res.json()) as { message?: string }).message ?? message;
      } catch {
        /* not JSON */
      }
      throw new ShareError(res.status, message);
    }
    return new Uint8Array(await res.arrayBuffer());
  },
};
