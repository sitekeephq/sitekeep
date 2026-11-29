import { describe, expect, it } from "vitest";
import { friendlyMessage, friendlyNetworkMessage, looksTechnical } from "../../src/shared/lib/friendly-error";

describe("friendly error messages (#207 §5)", () => {
  it("turns an Autodesk OAuth 401 into a sentence with a fix", () => {
    const text = friendlyMessage(502, 'Autodesk OAuth 401: {"developerMessage":"The client_id specified does not have access"}');
    expect(text).toBe("Autodesk bağlantısı reddedildi. Yöneticiden Forma (Autodesk) ayarlarını kontrol etmesini isteyin.");
  });

  it("keeps a sentence the server already wrote for people", () => {
    expect(friendlyMessage(400, "Bu klasöre yükleme izniniz yok.")).toBe("Bu klasöre yükleme izniniz yok.");
    expect(friendlyMessage(401, "E-posta veya şifre hatalı.")).toBe("E-posta veya şifre hatalı.");
  });

  it("explains a bare status with what to do", () => {
    expect(friendlyMessage(403, "HTTP 403")).toMatch(/yetkiniz yok.*Proje yöneticisinden/);
    expect(friendlyMessage(404, "HTTP 404")).toMatch(/bulunamadı/);
    expect(friendlyMessage(500, "Internal Server Error")).toMatch(/beklenmeyen bir hata/);
    expect(friendlyMessage(503, "HTTP 503")).toMatch(/yanıt vermiyor/);
    expect(friendlyMessage(409, "version_conflict")).toMatch(/değişti/);
  });

  it("names socket and mail errors plainly", () => {
    expect(friendlyMessage(500, "connect ECONNREFUSED 10.0.0.4:443")).toMatch(/Dış hizmete ulaşılamadı/);
    expect(friendlyMessage(500, "Invalid login: 535 5.7.8 Authentication failed")).toMatch(/SMTP/);
    expect(friendlyNetworkMessage("Failed to fetch")).toMatch(/İnternet bağlantınızı/);
  });

  it("tells technical texts from sentences", () => {
    expect(looksTechnical("HTTP 500")).toBe(true);
    expect(looksTechnical("invalid_grant")).toBe(true);
    expect(looksTechnical("NOT_FOUND")).toBe(true);
    expect(looksTechnical("Dosya adı boş olamaz.")).toBe(false);
  });
});
