import page from "@/web/page.html" with { type: "text" };
// The shared Wazoo tokens, copied from wazoo.dev and served from here so the page needs no network.
import tokens from "@/web/tokens.css" with { type: "text" };

/**
 * PAGE is the web view's HTML, bundled as text so the same page works under Bun and on Workers. Bun's types call an
 * HTML import a bundle, but `type: "text"` makes it a string, which String() keeps as is.
 */
export const PAGE: string = String(page);

/** TOKENS is the shared Wazoo token stylesheet, bundled as text. */
export const TOKENS: string = tokens;
