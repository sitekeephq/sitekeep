/**
 * A picture of the page for "Geri bildirim gönder" (#207 §11), without a library: the page is copied
 * into an SVG <foreignObject> with its styles and drawn on a canvas. Canvases on the page (models,
 * drawings) are copied as images. Some browsers refuse to read such a canvas back (Safari): then there
 * is no screenshot and the person can attach an image instead. Nothing is sent anywhere by this file.
 */
const MAX_WIDTH = 1600;

function cssText(): string {
  let out = "";
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) out += `${rule.cssText}\n`;
    } catch {
      // A cross-origin sheet: skipped.
    }
  }
  return out;
}

export async function captureScreenshot(root: HTMLElement = document.body): Promise<string | null> {
  try {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const clone = root.cloneNode(true) as HTMLElement;
    // Canvases do not copy their pixels: put an image in their place.
    const live = root.querySelectorAll("canvas");
    clone.querySelectorAll("canvas").forEach((c, i) => {
      try {
        const img = document.createElement("img");
        img.src = (live[i] as HTMLCanvasElement).toDataURL("image/png");
        img.style.cssText = c.getAttribute("style") ?? "";
        img.width = (live[i] as HTMLCanvasElement).clientWidth;
        img.height = (live[i] as HTMLCanvasElement).clientHeight;
        c.replaceWith(img);
      } catch {
        c.remove();
      }
    });
    clone.querySelectorAll("script, iframe, video, [data-no-screenshot]").forEach((e) => e.remove());
    clone.style.margin = "0";
    const theme = document.documentElement.dataset.theme ?? "light";
    const html = new XMLSerializer().serializeToString(clone);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<foreignObject x="0" y="${-window.scrollY}" width="100%" height="${document.documentElement.scrollHeight}">` +
      `<html xmlns="http://www.w3.org/1999/xhtml" data-theme="${theme}"><head><style>${cssText().replace(/<\/style/gi, "")}</style></head>${html}</html>` +
      `</foreignObject></svg>`;
    const img = new Image();
    img.decoding = "async";
    const loaded = new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("image"));
    });
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await loaded;
    const scale = Math.min(1, MAX_WIDTH / width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = getComputedStyle(document.body).backgroundColor || "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.8);
  } catch {
    return null;
  }
}
