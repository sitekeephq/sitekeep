/**
 * Review page API (#207; apps/server/src/workflow/routes/review-page.ts): the review's own markups and
 * stamps, the pinned files' content, back to the previous step, files added / removed while it runs.
 */
import type { MarkupDto, MarkupShape, ReviewDetailDto } from "@sitekeep/shared";
import { del, get, patch, post, qs } from "../../shared/api/client";

export const reviewPageApi = {
  contentUrl: (pid: string, rid: string, rfid: string) => `/api/v1/projects/${pid}/reviews/${rid}/files/${rfid}/content`,
  markups: (pid: string, rid: string, versionId?: string) =>
    get<MarkupDto[]>(`/projects/${pid}/reviews/${rid}/markups${qs({ versionId })}`),
  createMarkup: (pid: string, rid: string, m: { versionId: string; page: number; shapes: MarkupShape[] }) =>
    post<MarkupDto>(`/projects/${pid}/reviews/${rid}/markups`, m),
  updateMarkup: (pid: string, rid: string, mid: string, m: { page?: number; shapes?: MarkupShape[] }) =>
    patch<MarkupDto>(`/projects/${pid}/reviews/${rid}/markups/${mid}`, m),
  deleteMarkup: (pid: string, rid: string, mid: string) => del(`/projects/${pid}/reviews/${rid}/markups/${mid}`),
  releaseMarkup: (pid: string, rid: string, mid: string) => post<MarkupDto>(`/projects/${pid}/reviews/${rid}/markups/${mid}/release`),
  returnStep: (pid: string, rid: string, body: { comment?: string | null; stepIndex?: number }) =>
    post<ReviewDetailDto>(`/projects/${pid}/reviews/${rid}/return`, body),
  addFiles: (pid: string, rid: string, versionIds: string[]) => post<ReviewDetailDto>(`/projects/${pid}/reviews/${rid}/files`, { versionIds }),
  removeFile: (pid: string, rid: string, rfid: string, comment?: string | null) =>
    del<ReviewDetailDto>(`/projects/${pid}/reviews/${rid}/files/${rfid}${qs({ comment: comment || undefined })}`),
};
