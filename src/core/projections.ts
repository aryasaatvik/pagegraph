/**
 * Projections of the SEO graph: sitemap.xml, robots.txt, and single-node
 * inspection. Pure functions — the origin, the host's indexability, and the
 * robots disallow list are injected by the caller, never read from the
 * environment or a generated file.
 */

import type { SeoEdge, SeoGraph, SeoNode } from "./graph";
import { pageVersions } from "./languages";
import { pageUrl } from "./page-url";

export interface ProjectionConfig {
  origin: string;
  indexable: boolean;
}

export interface RobotsConfig extends ProjectionConfig {
  /** Path prefixes to disallow on an indexable host (e.g. the app-only groups). */
  disallow: ReadonlyArray<string>;
  /**
   * Origin-wide Content-Signal preferences
   * (https://contentsignals.org/), emitted as `Content-Signal: <value>` under
   * `User-agent: *` on an indexable host. Omit for none. The plugin never
   * invents a default — pass the policy you want, e.g.
   * `"search=yes, ai-input=yes, ai-train=yes"`.
   */
  contentSignal?: string | undefined;
  /**
   * Extra full lines in the indexable `User-agent: *` group, after
   * Content-Signal (if any) and before Allow/Disallow. Use for directives the
   * plugin does not model, or to compose {@link contentSignal} yourself.
   */
  directives?: ReadonlyArray<string> | undefined;
  /**
   * Let crawlers fetch a host that is not indexable, so they can read its `noindex`. The host must
   * send one itself, as an `X-Robots-Tag` header or a robots meta; without it, it can be indexed.
   * The file lists no sitemap and keeps `disallow`. Defaults to disallowing everything.
   */
  crawlWhenNotIndexable?: boolean | undefined;
  /**
   * Last-mile override: receives the rendered robots.txt and returns the file
   * to emit. Runs for indexable and preview hosts. Use when you need to wrap
   * or replace the default body rather than add group lines.
   */
  transform?: ((robots: string) => string) | undefined;
}

export interface NodeReport {
  node: SeoNode;
  inSitemap: boolean;
  incoming: Array<SeoEdge>;
  outgoing: Array<SeoEdge>;
}

const escapeXml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

/** The robots value a page renders: its head's own, else its route's. */
export const pageRobots = (node: SeoNode): string | undefined =>
  node.head?.robots ?? node.policy.robots;

/** Whether a robots value keeps a page out of search: `noindex`, or `none`, which implies it. */
export function hasNoindex(robots: string | undefined): boolean {
  const directives = robots?.toLowerCase().split(/[\s,]+/) ?? [];
  return directives.includes("noindex") || directives.includes("none");
}

/** Whether a page declares, in its head or on its route, that search must leave it out. */
export const isNoindex = (node: SeoNode): boolean => hasNoindex(pageRobots(node));

/**
 * A node belongs in the sitemap when it declares a positive sitemap policy, is not
 * a redirect, is not robots-noindexed, and is not a param template (a route whose
 * path still contains a `$` segment — those exist only so their instances inherit).
 */
export function isSitemapEligible(node: SeoNode): boolean {
  if (node.policy.redirectTo !== undefined) return false;
  if (isNoindex(node)) return false;
  if (!node.policy.sitemap) return false; // false or absent
  if (node.path.includes("$")) return false;
  return true;
}

/**
 * The date a node's content last changed, as declared: an instance's
 * `modifiedAt`, else its `publishedAt`; a route's own `modifiedAt`. A node with
 * no date (a docs page without frontmatter dates, an undated route) returns
 * undefined, and the sitemap omits its `<lastmod>`.
 */
export function lastModified(node: SeoNode): string | undefined {
  if (node.instance) return node.instance.modifiedAt ?? node.instance.publishedAt;
  return node.policy.modifiedAt;
}

/** An ISO 8601 date, or a date-time that states its offset. */
const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/**
 * Parse a declared date to epoch milliseconds, or undefined when it is not an
 * ISO 8601 date (`2026-09-29`) or offset date-time (`2026-09-29T10:00:00Z`) on a
 * real calendar day. `Date.parse` alone would accept "Sep 29" in the host's
 * zone and roll "2026-02-30" into March; either would publish a wrong
 * `<lastmod>`. The `invalid-date` check reports the undefined case, so
 * projections that meet one fail loudly.
 */
export function parseDeclaredDate(value: string): number | undefined {
  const match = ISO_DATE.exec(value);
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
}

function sitemapLastmod(node: SeoNode): string | undefined {
  const date = lastModified(node);
  if (date === undefined) return undefined;
  const time = parseDeclaredDate(date);
  if (time === undefined) {
    throw new Error(`"${node.path}" declares an invalid date "${date}"; run \`pagegraph check\`.`);
  }
  return new Date(time).toISOString();
}

/** One `<url>`; a page in several languages also names every version of itself. */
function renderUrlEntry(
  url: string,
  lastmod: string | undefined,
  node: SeoNode,
  alternates: ReadonlyArray<{ readonly language: string; readonly url: string }>,
): string {
  const sitemap = node.policy.sitemap;
  // isSitemapEligible guarantees a positive policy before this runs.
  const { changeFrequency, priority } = sitemap as { changeFrequency: string; priority: number };
  const lines = [`  <url>`, `    <loc>${escapeXml(url)}</loc>`];
  if (lastmod) lines.push(`    <lastmod>${lastmod}</lastmod>`);
  lines.push(
    `    <changefreq>${changeFrequency}</changefreq>`,
    `    <priority>${priority.toFixed(1)}</priority>`,
    ...alternates.map(
      (alternate) =>
        `    <xhtml:link rel="alternate" hreflang="${alternate.language}" href="${escapeXml(alternate.url)}"/>`,
    ),
    `  </url>`,
  );
  return lines.join("\n");
}

/**
 * Render sitemap.xml from the graph. Each entry's `<lastmod>` is its
 * {@link lastModified} date: frontmatter for content instances, the declared
 * `modifiedAt` for routes. Route entries are sorted by path, then instances follow in collection order.
 * `indexable` is intentionally unused — the sitemap body is host-independent;
 * robots.txt is what gates crawling.
 *
 * A page's live translations follow it, each with the same alternates and dates. Drafts are absent.
 */
export function renderSitemap(graph: SeoGraph, cfg: ProjectionConfig): string {
  const nodes = [...graph.nodes.values()];
  const staticNodes = nodes
    .filter((node) => node.source === "route" && isSitemapEligible(node))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const instanceNodes = nodes.filter((node) => node.source !== "route" && isSitemapEligible(node));

  const seen = new Set<string>();
  const entries: Array<string> = [];
  let isLocalized = false;
  for (const node of [...staticNodes, ...instanceNodes]) {
    const original = pageUrl(cfg.origin, node.path);
    const alternates = pageVersions(graph, node.path).map(({ language, path }) => ({
      language,
      url: pageUrl(cfg.origin, path),
    }));
    const urls = alternates.length === 0 ? [original] : alternates.map(({ url }) => url);
    if (alternates.length > 0) {
      isLocalized = true;
      alternates.push({ language: "x-default", url: original });
    }
    for (const url of urls) {
      const key = url.toLowerCase().replace(/\/$/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(renderUrlEntry(url, sitemapLastmod(node), node, alternates));
    }
  }
  const namespaces = isLocalized ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : "";

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${namespaces}>\n${entries.join(
    "\n",
  )}\n</urlset>\n`;
}

/** Format a Content-Signal robots.txt directive from the preference list. */
export function contentSignal(value: string): string {
  return `Content-Signal: ${value}`;
}

const groupLines = (cfg: RobotsConfig): Array<string> => {
  const lines: Array<string> = [];
  if (cfg.contentSignal !== undefined && cfg.contentSignal !== "") {
    lines.push(contentSignal(cfg.contentSignal));
  }
  for (const directive of cfg.directives ?? []) {
    if (directive !== "") lines.push(directive);
  }
  return lines;
};

/**
 * Render robots.txt. A non-indexable host (previews) gets a disallow-all, or
 * with `crawlWhenNotIndexable` an open file, and never a Sitemap line; an indexable host disallows exactly the prefixes the caller
 * passes. Pages that declare `robots: noindex` are intentionally NOT added as
 * Disallow entries — a Disallow would stop crawlers reaching the page to read its
 * `noindex, follow` meta, so the graph's per-node robots policy never feeds this
 * list. `graph` is unused — kept for signature parity with the other projections,
 * which callers load the graph once for and pass to each.
 *
 * Origin-wide group directives (`contentSignal`, `directives`) are indexable-host
 * only. {@link RobotsConfig.transform} always runs last so a consumer can override
 * the whole file.
 */
export function renderRobots(_graph: SeoGraph, cfg: RobotsConfig): string {
  const rules = ["Allow: /", ...cfg.disallow.map((path) => `Disallow: ${path}`)];
  const rendered = cfg.indexable
    ? [
        "User-agent: *",
        ...groupLines(cfg),
        ...rules,
        "",
        `Sitemap: ${cfg.origin}/sitemap.xml`,
        `Host: ${cfg.origin}`,
        "",
      ].join("\n")
    : ["User-agent: *", ...(cfg.crawlWhenNotIndexable === true ? rules : ["Disallow: /"]), ""].join(
        "\n",
      );
  return cfg.transform === undefined ? rendered : cfg.transform(rendered);
}

/** Inspect a single node: its declaration, sitemap eligibility, and edges. */
export function inspectNode(graph: SeoGraph, path: string): NodeReport | undefined {
  const node = graph.nodes.get(path);
  if (!node) return undefined;
  return {
    node,
    inSitemap: isSitemapEligible(node),
    incoming: graph.edges.filter((edge) => edge.to === path),
    outgoing: graph.edges.filter((edge) => edge.from === path),
  };
}
