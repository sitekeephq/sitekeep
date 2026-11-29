/** External document links and external transmittals (docs/features/DOCUMENT_SHARING.md). */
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
  items?: { id: string; name: string; version: number; size: number }[];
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
};
