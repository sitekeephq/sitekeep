import { getSetting } from "../../ai/settings.js";
import type { Db } from "../../db/index.js";
import { killSwitchOn } from "../../privacy/settings.js";

export interface SharingSettings {
  /** Administration switch: off = no new links and existing ones stop opening. */
  externalLinksEnabled: boolean;
  /** Longest life of a link in days. */
  maxDays: number;
}

export const SHARING_SETTINGS_KEY = "sharing.external";
export const DEFAULT_SHARING: SharingSettings = { externalLinksEnabled: true, maxDays: 90 };

export async function getSharingSettings(db: Db): Promise<SharingSettings> {
  return { ...DEFAULT_SHARING, ...(await getSetting<Partial<SharingSettings>>(db, SHARING_SETTINGS_KEY, {})) };
}

/** Links are in use: the administration switch is on and "Tüm Dış Bağlantıları Kapat" is not (it suspends inbound access too). */
export async function externalLinksActive(db: Db): Promise<boolean> {
  return (await getSharingSettings(db)).externalLinksEnabled && !killSwitchOn();
}
