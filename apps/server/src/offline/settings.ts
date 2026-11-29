/**
 * Offline mode (installable app, service worker, offline queue: apps/web/src/offline). On by default;
 * a system administrator turns it off under Administration → Settings, and every browser then removes
 * its service worker, caches and queued requests the next time it asks (GET /offline/settings).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { audit } from "../core/platform/audit.js";
import { forbidden } from "../core/platform/http.js";
import { msg } from "../i18n/index.js";
import { getSetting, putSetting } from "../ai/settings.js";

export const OFFLINE_SETTING = "offline.mode";

export interface OfflineSettings {
  enabled: boolean;
}

export async function getOfflineSettings(db: Db): Promise<OfflineSettings> {
  const v = await getSetting<Partial<OfflineSettings> | null>(db, OFFLINE_SETTING, null);
  return { enabled: v?.enabled !== false };
}

export async function offlineSettingsRoutes(api: FastifyInstance, db: Db) {
  // Signed-in users: whether this browser may keep the app and a queue offline.
  api.get("/offline/settings", async () => getOfflineSettings(db));

  api.put("/admin/settings/offline", async (req) => {
    if (!req.user?.isAdmin) throw forbidden(msg("admin:errors.adminOnly"));
    const body = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    await putSetting(db, OFFLINE_SETTING, { enabled: body.enabled }, req.user.id);
    await audit(db, { userId: req.user.id, action: "settings.offline_updated", details: body });
    return getOfflineSettings(db);
  });
}
