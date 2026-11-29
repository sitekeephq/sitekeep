/** #207 P2 sheets specs: a project of its own with the check after reading on and a two-sheet PDF read. */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { expect, type Page } from "@playwright/test";

async function drawingSet(pages: { no: string; title: string }[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([1190, 842]);
    const put = (text: string, x: number, y: number, size = 8) => page.drawText(text, { x, y, size, font });
    put(p.title, 80, 780, 18);
    put("PAFTA ADI", 860, 196, 6);
    put(p.title, 860, 184, 10);
    put(`PAFTA NO: ${p.no}`, 1040, 140, 7);
  }
  return Buffer.from(await doc.save());
}

export async function sheetProject(page: Page, prefix: string) {
  const code = `${prefix}${Date.now().toString(36).toUpperCase()}`.slice(0, 12);
  const res = await page.request.post("/api/v1/projects", { data: { code, name: `${code} Pafta`, template: "empty" } });
  expect(res.ok(), await res.text()).toBe(true);
  const project = (await res.json()) as { id: string; rootFolderId: string };
  const api = `/api/v1/projects/${project.id}`;
  const folder = await page.request.post(`${api}/folders`, { data: { parentId: project.rootFolderId, name: "Paftalar" } });
  const folderId = ((await folder.json()) as { id: string }).id;
  expect((await page.request.patch(`${api}/folders/${folderId}`, { data: { state: "shared" } })).ok()).toBe(true);
  expect((await page.request.put(`${api}/sheet-settings`, { data: { confirmAfterReading: true } })).ok()).toBe(true);
  const up = await page.request.post(`${api}/folders/${folderId}/files`, {
    multipart: {
      file: {
        name: "Mimari Set.pdf",
        mimeType: "application/pdf",
        buffer: await drawingSet([
          { no: "PRJ-ABC-ZZ-01-DR-A-0101", title: "ZEMIN KAT PLANI" },
          { no: "PRJ-ABC-ZZ-01-DR-A-0102", title: "BIRINCI KAT PLANI" },
        ]),
      },
    },
  });
  expect(up.ok(), await up.text()).toBe(true);
  await expect
    .poll(async () => ((await (await page.request.get(`${api}/sheets/pending`)).json()) as { total: number }).total, { timeout: 60_000 })
    .toBe(2);
  return { project, api };
}

