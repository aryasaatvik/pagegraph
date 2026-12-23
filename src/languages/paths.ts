/** Public paths of translated pages: `/es/pricing` is `/pricing` in Spanish. */

/** The path a page is listed under: decoded, without a trailing slash. */
export function pagePath(pathname: string): string {
  let path = pathname;
  try {
    path = decodeURI(pathname);
  } catch {
    // A malformed escape names no page.
  }
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/** Split an exact language segment from the front of a pathname. */
export function splitLanguage(
  pathname: string,
  languages: Readonly<Record<string, unknown>>,
): { readonly language: string; readonly pathname: string } | undefined {
  const [, language = ""] = pathname.split("/", 2);
  if (!Object.hasOwn(languages, language)) return undefined;
  return { language, pathname: pathname.slice(language.length + 1) || "/" };
}

export const joinLanguage = (language: string, pathname: string): string =>
  `/${language}${pathname === "/" ? "" : pathname}`;

/** Start mounts the router under Vite's `base`; the language segment follows it. */
export const routerBase = (): string => {
  const base = `/${(process.env.TSS_ROUTER_BASEPATH ?? "").replace(/^\/+|\/+$/g, "")}`;
  return base === "/" ? "" : base;
};
