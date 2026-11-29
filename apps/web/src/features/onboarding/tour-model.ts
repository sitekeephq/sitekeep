/** Finds the model the product tour walks to (#289 T1); see pickTourModel. */
import { api } from "../../shared/api/api";
import { documentsApi } from "../documents/api";
import { pickTourModel, type TourModel } from "./tour";

/**
 * The first suitable model and the folders from the project root down to it. `folders` is null when the
 * chain cannot be walked from the root (a folder on the way is hidden from this person): the tour then
 * still opens the model in the viewer but leaves out the folder steps. No ready model: null.
 */
export async function findTourModel(projectId: string, rootFolderId: string): Promise<TourModel | null> {
  const model = pickTourModel(await api.models(projectId));
  if (!model) return null;
  let folders: TourModel["folders"] = null;
  try {
    const { path } = await documentsApi.folder(projectId, model.folderId);
    const at = path.findIndex((f) => f.id === rootFolderId);
    const below = at === -1 ? null : path.slice(at + 1);
    if (below && below.every((f, i) => f.parentId === (i === 0 ? rootFolderId : below[i - 1]!.id))) {
      folders = below.map((f) => ({ id: f.id, name: f.name }));
    }
  } catch {
    folders = null;
  }
  return { versionId: model.id, folders };
}
