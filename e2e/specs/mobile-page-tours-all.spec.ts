import { test } from "../support/fixtures";
import { pageTourFlow } from "../support/page-tour-flow";

// #289 T6 on the iPhone: pages that got their tour in #289.
for (const [section, text, ready] of [
  ["today", "Bugün", '[data-tour="today-grid"]'],
  ["settings", "Proje Ayarları", ".project-outlet .settings-tabs"],
  ["locations", "Konumlar", ".project-outlet h1"],
] as const) {
  test(`iPhone page tour on ${section}`, async ({ page }) => {
    await pageTourFlow(page, { section, text, ready });
  });
}
