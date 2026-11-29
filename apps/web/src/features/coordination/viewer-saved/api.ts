/** API client for the 3D viewer's saved views and selection sets (#207; server coordination/routes/viewer-saved.ts). */
import type {
  ViewerSavedUpdate,
  ViewerSavedViewDto,
  ViewerSavedViewInput,
  ViewerSelectionSetDto,
  ViewerSelectionSetInput,
} from "@sitekeep/shared";
import type { ModelVersion } from "../../../shared/api/api";
import { del, get, patch, post } from "../../../shared/api/client";

export const viewerSavedApi = {
  views: (pid: string) => get<ViewerSavedViewDto[]>(`/projects/${pid}/viewer-views`),
  view: (pid: string, id: string) => get<ViewerSavedViewDto>(`/projects/${pid}/viewer-views/${id}`),
  createView: (pid: string, body: ViewerSavedViewInput) => post<ViewerSavedViewDto>(`/projects/${pid}/viewer-views`, body),
  updateView: (pid: string, id: string, body: ViewerSavedUpdate) => patch<ViewerSavedViewDto>(`/projects/${pid}/viewer-views/${id}`, body),
  removeView: (pid: string, id: string) => del<{ ok: boolean }>(`/projects/${pid}/viewer-views/${id}`),
  sets: (pid: string) => get<ViewerSelectionSetDto[]>(`/projects/${pid}/viewer-selection-sets`),
  createSet: (pid: string, body: ViewerSelectionSetInput) => post<ViewerSelectionSetDto>(`/projects/${pid}/viewer-selection-sets`, body),
  updateSet: (pid: string, id: string, body: ViewerSavedUpdate) => patch<ViewerSelectionSetDto>(`/projects/${pid}/viewer-selection-sets/${id}`, body),
  removeSet: (pid: string, id: string) => del<{ ok: boolean }>(`/projects/${pid}/viewer-selection-sets/${id}`),
  /** PDF, DXF and DWG files for the 2D/3D split view (latest versions the caller can see). */
  drawings: (pid: string) => get<ModelVersion[]>(`/projects/${pid}/models?kind=drawings`),
};
