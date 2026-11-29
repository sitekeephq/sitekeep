/** API client for automatic review start rules (#213, Project Settings → Otomatik İnceleme Kuralları). */
import type { AutoReviewEvent, AutoReviewItemStatus, AutoReviewRuleDto, AutoReviewRuleInput, AutoReviewTestDto } from "@sitekeep/shared";
import { request } from "./client";

export interface AutoReviewRunItemDto {
  id: string;
  fileId: string;
  fileName: string;
  event: AutoReviewEvent;
  actorName: string | null;
  status: AutoReviewItemStatus;
  reviewId: string | null;
  error: string | null;
  at: string;
}

export interface AutoReviewTestInput {
  folderIds: string[];
  includeSubfolders?: boolean;
  templateId?: string;
  titlePattern?: string | null;
  name?: string;
}

export const autoReviewsApi = {
  list: (pid: string) => request<AutoReviewRuleDto[]>("GET", `/projects/${pid}/auto-review-rules`),
  create: (pid: string, input: AutoReviewRuleInput) => request<AutoReviewRuleDto>("POST", `/projects/${pid}/auto-review-rules`, input),
  update: (pid: string, id: string, input: Partial<AutoReviewRuleInput> & { addFolderIds?: string[] }) =>
    request<AutoReviewRuleDto>("PATCH", `/projects/${pid}/auto-review-rules/${id}`, input),
  remove: (pid: string, id: string) => request<{ ok: true }>("DELETE", `/projects/${pid}/auto-review-rules/${id}`),
  runs: (pid: string, id: string) => request<AutoReviewRunItemDto[]>("GET", `/projects/${pid}/auto-review-rules/${id}/runs`),
  test: (pid: string, input: AutoReviewTestInput) => request<AutoReviewTestDto>("POST", `/projects/${pid}/auto-review-rules/test`, input),
  foldersByPath: (pid: string, pattern: string) =>
    request<{ total: number; folders: { id: string; path: string }[] }>("POST", `/projects/${pid}/auto-review-rules/folders-by-path`, { pattern }),
};
