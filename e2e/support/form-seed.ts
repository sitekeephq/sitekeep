import type { APIRequestContext, APIResponse } from "@playwright/test";

async function expectJson<T>(response: APIResponse, operation: string): Promise<T> {
  if (!response.ok()) throw new Error(`${operation} failed (${response.status()}): ${await response.text()}`);
  return (await response.json()) as T;
}

/** A one-item form template in the project (Field module). */
export async function seedTemplate(request: APIRequestContext, projectId: string, name: string) {
  return expectJson<{ id: string }>(
    await request.post(`/api/v1/projects/${projectId}/form-templates`, {
      data: {
        code: `E2E${Date.now().toString(36).toUpperCase()}`,
        name,
        schema: { sections: [{ id: "details", title: "Kontrol Bilgileri", items: [{ id: "note", type: "text", label: "Saha notu" }] }] },
      },
    }),
    "form template seed",
  );
}
