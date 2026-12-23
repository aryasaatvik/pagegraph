/**
 * Absolute URL of a page, the one form every output shares: canonical, `og:url`, sitemap `<loc>`,
 * JSON-LD. The home page keeps its slash (`https://example.com/`), as browsers and crawlers write it.
 */
export function pageUrl(origin: string, path: string): string {
  return `${origin}${path === "" ? "/" : path}`;
}
