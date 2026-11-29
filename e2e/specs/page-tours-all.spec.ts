import { test } from "../support/fixtures";
import { pageTourFlow } from "../support/page-tour-flow";

// #289 T6: every menu page has a page tour; a few that had none before, on the desktop.
for (const [section, text, ready] of [
  ["today", "Bugün", '[data-tour="today-grid"]'],
  ["locations", "Konumlar", ".project-outlet h1"],
  ["settings", "Proje Ayarları", ".project-outlet .settings-tabs"],
  ["deleted", "Silinenler", ".project-outlet h1"],
  ["works", "İşler", ".project-outlet h1"],
] as const) {
  test(`page tour on ${section}`, async ({ page }) => {
    await pageTourFlow(page, { section, text, ready });
  });
}
