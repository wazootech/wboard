import { escapeHtml } from "@/web/html.ts";

/** NoticeLink is a link a notice page offers, such as "Sign in with GitHub". */
export interface NoticeLink {
  href: string;
  label: string;
}

/**
 * notice renders a small page for the hosted dashboard's sign-in and error states, styled with the shared tokens, which
 * every org's dashboard serves without sign-in at `/<org>/tokens.css`, with the favicon beside them.
 */
export function notice(status: number, title: string, message: string, links: NoticeLink[] = [], css = ""): Response {
  const items = links.map((link) => `<a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>`).join(" · ");
  // The favicon is served beside the tokens, at `/<org>/favicon.svg`.
  const icon = css.replace(/tokens\.css$/, "favicon.svg");
  const sheet = css
    ? `<link rel="stylesheet" href="${escapeHtml(css)}" /><link rel="icon" type="image/svg+xml" href="${escapeHtml(icon)}" />`
    : "";
  const html = `<!doctype html>
<html lang="en" data-wz-density="compact"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>wboard · ${escapeHtml(title)}</title>${sheet}
<style>body{margin:0;padding:var(--wz-space-6) var(--wz-space-3);background:var(--wz-bg);color:var(--wz-text);
font:var(--wz-text-body)/var(--wz-leading-body) var(--wz-font-body)}h1{color:var(--wz-heading);font-size:var(--wz-text-h3);
font-family:var(--wz-font-heading)}a{color:var(--wz-primary-text)}</style></head>
<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><p>${items}</p></body></html>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

/** redirect answers with a 302 to a path on this host. */
export const redirect = (location: string): Response =>
  new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });
