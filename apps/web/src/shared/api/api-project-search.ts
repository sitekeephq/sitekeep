import type { ProjectSearchDto } from "@sitekeep/shared";
import { request } from "./client";

export const projectSearchApi = {
  search: (pid: string, q: string) => request<ProjectSearchDto>("GET", `/projects/${pid}/search/all?q=${encodeURIComponent(q)}`),
};
