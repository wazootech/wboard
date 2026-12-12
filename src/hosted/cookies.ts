/** CookieOptions says where a cookie applies and for how long, in seconds. */
export interface CookieOptions {
  maxAge: number;
  path: string;
}

/** readCookie returns one cookie's value from a request, or undefined. */
export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** setCookie writes an HttpOnly, SameSite=Lax cookie, Secure whenever the request came over HTTPS. */
export function setCookie(request: Request, name: string, value: string, options: CookieOptions): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${name}=${value}; Path=${options.path}; Max-Age=${options.maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

/** clearCookie writes a cookie that removes `name` at `path`. */
export const clearCookie = (request: Request, name: string, path = "/"): string =>
  setCookie(request, name, "", { maxAge: 0, path });

/** withCookies returns a copy of a response that also sets the given cookies. */
export function withCookies(response: Response, cookies: (string | undefined)[]): Response {
  const wanted = cookies.filter((cookie): cookie is string => Boolean(cookie));
  if (wanted.length === 0) return response;
  const copy = new Response(response.body, response);
  for (const cookie of wanted) copy.headers.append("set-cookie", cookie);
  return copy;
}
