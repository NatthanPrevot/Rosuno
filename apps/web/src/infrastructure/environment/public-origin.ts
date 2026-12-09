// The site's trusted public origin for absolute addresses in search results
// and link previews (DEV-001; the same setting the sign-in emails and the
// payment redirects use: ROSUNO_AUTH_PUBLIC_ORIGIN).
//
// Read strictly: an https origin with no path, query or fragment (an http
// origin only for localhost); anything else is no origin, and the caller
// then draws no absolute address.

export function publicOriginOf(value: string | undefined): URL | null {
  if (value === undefined || value.trim() !== value || value === "") {
    return null;
  }
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== "" ||
      url.pathname !== "/"
    ) {
      return null;
    }
    return new URL(url.origin);
  } catch {
    return null;
  }
}

export function configuredPublicOrigin(): URL | null {
  return publicOriginOf(process.env.ROSUNO_AUTH_PUBLIC_ORIGIN);
}
