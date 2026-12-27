/**
 * The card a chat app (WhatsApp, Teams, Slack, Outlook …) shows for a pasted link (docs/features/DOCUMENT_SHARING.md#link-preview):
 * Open Graph and Twitter tags in index.html. index.html carries generic SiteKeep tags; for the page behind an
 * external link (/share) the server puts in a generic "files were shared with you" card with the SiteKeep picture.
 *
 * Nothing about the link goes in: no file, project or sender name. The link's token is in the address fragment,
 * which the app fetching the card never sends, so the server could not tell one link from another anyway.
 * og:image must be absolute: CDE_PUBLIC_URL (or PUBLIC_URL) when set, else the address the request came to.
 */
import { msg, render } from "../i18n/index.js";

export const SHARE_CARD_IMAGE = "/brand/sitekeep-og.png";
const IMAGE_WIDTH = 1200;
const IMAGE_HEIGHT = 630;

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Whether a request path is the page behind an external link (the fragment never reaches the server). */
export function isSharePath(url: string): boolean {
  const pathname = url.split(/[?#]/)[0] ?? "";
  return pathname === "/share" || pathname === "/share/";
}

/** index.html with the external link's generic card instead of its own Open Graph and Twitter tags. */
export function withShareCard(html: string, base: string, lang: string): string {
  const root = base.replace(/\/+$/, "");
  const title = escape(render(lang, msg("documents:share.card.title")));
  const description = escape(render(lang, msg("documents:share.card.description")));
  const alt = escape(render(lang, msg("documents:share.card.imageAlt")));
  const image = escape(`${root}${SHARE_CARD_IMAGE}`);
  const tags = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="SiteKeep" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${escape(`${root}/share`)}" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="${IMAGE_WIDTH}" />`,
    `<meta property="og:image:height" content="${IMAGE_HEIGHT}" />`,
    `<meta property="og:image:alt" content="${alt}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta name="twitter:image" content="${image}" />`,
    `<meta name="description" content="${description}" />`,
  ].join("\n    ");
  const stripped = html
    .replace(/[ \t]*<meta\s+(?:property="og:[^"]*"|name="twitter:[^"]*"|name="description")[^>]*>\s*\n?/gi, "")
    .replace(/<title>[^<]*<\/title>/i, `<title>${title}</title>`);
  return stripped.replace(/<\/head>/i, `    ${tags}\n  </head>`);
}
