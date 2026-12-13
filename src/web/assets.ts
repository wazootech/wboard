import page from "@/web/page.html" with { type: "text" };
import favicon from "@/web/favicon.svg" with { type: "text" };
import settings from "@/web/settings.html" with { type: "text" };
// The shared Wazoo tokens, copied from wazoo.dev and served from here so the page needs no network.
import tokens from "@/web/tokens.css" with { type: "text" };

/**
 * PAGE is the web view's HTML, bundled as text so the same page works under Bun and on Workers. Bun's types call an
 * HTML import a bundle, but `type: "text"` makes it a string, which String() keeps as is.
 */
export const PAGE: string = String(page);

/** SETTINGS is the hosted settings page's HTML, bundled as text like PAGE. */
export const SETTINGS: string = String(settings);

/** FAVICON is the wazoo.dev favicon, an SVG bundled as text. */
export const FAVICON: string = favicon;

/** TOKENS is the shared Wazoo token stylesheet, bundled as text. */
export const TOKENS: string = tokens;
