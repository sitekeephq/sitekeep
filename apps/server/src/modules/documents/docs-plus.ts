import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../../app/deps.js";
import { attributeRoutes } from "./attributes.js";
import { nameFieldRoutes } from "./name-fields.js";
import { elementSearchRoutes } from "./element-search.js";
import { folderPathRoutes } from "./folder-path.js";
import { folderSearchRoutes } from "./folder-search.js";
import { savedSearchRoutes } from "./saved-searches.js";
import { searchRoutes } from "./search.js";
import { projectSearchRoutes } from "./project-search.js";
import { documentsViewRoutes } from "./view-prefs.js";
import { trashRoutes } from "./trash.js";
import { zipRoutes } from "./zip.js";

/** Docs depth (Sprint B): typed attributes, recycle bin, bulk zip download, search and saved searches. */
export async function docsPlusRoutes(api: FastifyInstance, deps: AppDeps) {
  await attributeRoutes(api, deps);
  await trashRoutes(api, deps);
  await zipRoutes(api, deps);
  await searchRoutes(api, deps);
  await nameFieldRoutes(api, deps);
  await elementSearchRoutes(api, deps);
  await projectSearchRoutes(api, deps);
  await savedSearchRoutes(api, deps);
  await folderPathRoutes(api, deps);
  await folderSearchRoutes(api, deps);
  await documentsViewRoutes(api, deps);
}
