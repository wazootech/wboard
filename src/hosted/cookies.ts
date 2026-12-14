/** CookieOptions says how long a cookie lasts, in seconds. */
export interface CookieOptions {
  maxAge: number;
}

const secure = (request: Request) => new URL(request.url).protocol === "https:";

/**
 * cookieName is the name a cookie is stored under. Over HTTPS it carries the `__Host-` prefix, so the browser only
 * accepts it from this exact host with `Secure` and `Path=/`: a sibling subdomain cannot plant or overwrite it.
 * Plain HTTP, used only for local development, cannot set prefixed cookies, so it keeps the bare name.
 */
export const cookieName = (request: Request, name: string): string => (secure(request) ? `__Host-${name}` : name);

/** readCookie returns one cookie's value from a request, or undefined. */
export function readCookie(request: Request, name: string): string | undefined {
  const wanted = cookieName(request, name);
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === wanted) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** setCookie writes a host-only, HttpOnly, SameSite=Lax cookie on `/`, Secure and `__Host-` prefixed over HTTPS. */
export function setCookie(request: Request, name: string, value: string, options: CookieOptions): string {
  const flags = secure(request) ? "; Secure" : "";
  return `${cookieName(request, name)}=${value}; Path=/; Max-Age=${options.maxAge}; HttpOnly; SameSite=Lax${flags}`;
}

/** clearCookie writes a cookie that removes `name`. */
export const clearCookie = (request: Request, name: string): string => setCookie(request, name, "", { maxAge: 0 });

/** withCookies returns a copy of a response that also sets the given cookies. */
export function withCookies(response: Response, cookies: (string | undefined)[]): Response {
  const wanted = cookies.filter((cookie): cookie is string => Boolean(cookie));
  if (wanted.length === 0) return response;
  const copy = new Response(response.body, response);
  for (const cookie of wanted) copy.headers.append("set-cookie", cookie);
  return copy;
}
