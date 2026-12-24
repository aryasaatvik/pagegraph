/**
 * `pagegraph/tanstack-start/server` — runtime. Serves the graph the
 * `pagegraph()` plugin built for this deployment:
 *
 * ```ts
 * // src/routes/robots[.]txt.ts
 * export const Route = createFileRoute("/robots.txt")({ server: { handlers: { GET: robotsTxt } } });
 * ```
 */

import { graph as graphJson, site as siteRuntime, markdown } from "virtual:pagegraph/runtime";

import type { SeoGraph } from "../core/graph";
import { isNoindex, renderRobots, renderSitemap } from "../core/projections";
import { graphFromJson } from "../core/wire";
import type { SiteRuntime } from "./graph";
import { llmsGroups, llmsMarkdown, type LlmsPage } from "../markdown/llms";
import { twinPath } from "../markdown/twin";
import { twinReaders } from "./twins";

let decoded: SeoGraph | undefined;

const unavailable = (): Error =>
  new Error(
    'pagegraph/tanstack-start/server has no graph: register pagegraph() from "pagegraph/tanstack-start" in vite.config.ts. ' +
      "(Inside the graph environment itself, the graph is still being built.)",
  );

/** The deployment's SEO graph. */
export function seoGraph(): SeoGraph {
  if (graphJson === null) throw unavailable();
  decoded ??= graphFromJson(graphJson);
  return decoded;
}

/** The deployment's origin, indexability, and robots policy. */
export function seoSite(): SiteRuntime {
  if (siteRuntime === null) throw unavailable();
  return siteRuntime;
}

/** What this deployment knows about itself only at runtime. */
export interface RuntimeSite {
  /**
   * Origin this deployment answers on, e.g. from an environment binding. Passing `undefined`
   * throws, so an unset binding cannot publish the configured origin.
   */
  readonly origin?: string;
  /**
   * Whether crawlers may index this deployment. By default only the origin the build was
   * configured with is indexable, so a production build served from a preview host is not.
   */
  readonly indexable?: boolean;
}

/** The part of a Start route handler's context these responses read. */
interface HandlerContext {
  readonly request: Request;
}

/** Used directly as a route handler, or called with the deployment's runtime identity. */
interface CrawlerFile {
  (runtime?: RuntimeSite): Response;
  (context: HandlerContext): Response;
}

const parseOrigin = (value: string | undefined): string => {
  if (value === undefined || !URL.canParse(value))
    throw new Error(`The runtime origin must be an absolute URL, not ${value}.`);
  return new URL(value).origin;
};

/**
 * Whether this deployment is indexable, and the origin named for it at runtime. An indexable
 * deployment asked through its route handler names none: a proxy or prerenderer may ask through
 * another host, so it publishes its configured origin. Any other deployment never falls back to
 * the configured origin, which may be production's.
 */
const deployment = (
  input: RuntimeSite | HandlerContext = {},
): { readonly origin: string | undefined; readonly indexable: boolean } => {
  const site = seoSite();
  if ("request" in input) {
    return {
      origin: site.indexable ? undefined : new URL(input.request.url).origin,
      indexable: site.indexable,
    };
  }
  const origin = "origin" in input ? parseOrigin(input.origin) : undefined;
  return {
    origin,
    indexable:
      input.indexable ?? (site.indexable && (origin === undefined || origin === site.origin)),
  };
};

/** `GET /robots.txt`: the robots policy; by default disallow-all on a non-indexable host. */
export const robotsTxt: CrawlerFile = (input?: RuntimeSite | HandlerContext) => {
  const site = seoSite();
  const { origin = site.origin, indexable } = deployment(input);
  return new Response(renderRobots(seoGraph(), { origin, indexable, ...site.robots }), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": indexable ? "public, max-age=86400" : "public, max-age=3600",
    },
  });
};

const UNKNOWN_ORIGIN_SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<!-- This deployment is not indexable and its origin is unknown. Use sitemapXml as the route handler, or pass sitemapXml({ origin }). -->
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>
`;

/** `GET /sitemap.xml`. */
export const sitemapXml: CrawlerFile = (input?: RuntimeSite | HandlerContext) => {
  const { origin: named, indexable } = deployment(input);
  const origin = named ?? (indexable ? seoSite().origin : undefined);
  return new Response(
    origin === undefined
      ? UNKNOWN_ORIGIN_SITEMAP
      : renderSitemap(seoGraph(), { origin, indexable }),
    {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    },
  );
};

/** Every live page with a rendered twin, under its language's name in the default language. */
function translatedPages(): ReadonlyArray<LlmsPage> {
  const { languages, nodes } = seoGraph();
  if (languages === undefined) return [];
  const names = new Intl.DisplayNames([languages.default], { type: "language" });
  return languages.translations.flatMap(({ path, source, language, status, ...listing }) => {
    const { title, pageTitle = title, description } = listing;
    const node = nodes.get(source);
    return status === "live" &&
      node?.markdown === "rendered" &&
      !isNoindex(node) &&
      pageTitle !== undefined &&
      description !== undefined
      ? [
          {
            document: { path, title: pageTitle, description },
            language: names.of(language) ?? language,
          },
        ]
      : [];
  });
}

/**
 * The pages llms.txt and llms-full.txt list: rendered twins and explicitly grouped pages, then the
 * twins of live translations. A page kept out of search is kept out of both files.
 */
function llmsPages(): ReadonlyArray<LlmsPage> {
  const pages = [...seoGraph().nodes.values()]
    .filter(
      (node) =>
        !node.path.includes("$") &&
        !isNoindex(node) &&
        (node.markdown === "rendered" || node.llms !== undefined),
    )
    .map((node) => {
      if (node.head?.title === undefined || node.head.description === undefined)
        throw new Error(
          `Markdown page ${node.path} must declare a graph head with title and description for llms.txt`,
        );
      return {
        document: {
          path: node.path,
          title: node.head.pageTitle ?? node.head.title,
          description: node.head.description,
        },
        ...(node.llms === undefined ? {} : { llms: node.llms }),
      };
    });
  return [...pages, ...translatedPages()];
}

/** The origin llms.txt links use; `undefined` keeps them root-relative. */
const llmsOrigin = (runtime: RuntimeSite | HandlerContext | undefined): string | undefined => {
  if (markdown === null)
    throw new Error("llms.txt requires pagegraph({ markdown: { origin } }) in vite.config.ts");
  const { origin, indexable } = deployment(runtime);
  return origin ?? (indexable ? markdown.origin : undefined);
};

/**
 * Generated llms.txt groups, using graph metadata without rendering pages. Links use the
 * `markdown.origin` of an indexable deployment, the given or requested origin of any other, and
 * are root-relative when neither is known.
 */
export function llmsSection(runtime?: RuntimeSite | HandlerContext): string {
  const origin = llmsOrigin(runtime);
  return llmsMarkdown(llmsPages(), origin);
}

export interface LlmsTxtOptions extends RuntimeSite {
  readonly sections?: ReadonlyArray<string> | undefined;
}

const llmsResponse = (body: ReadonlyArray<string>): Response =>
  new Response(`${body.filter(Boolean).join("\n\n")}\n`, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });

/** The runtime site an options object names, else the request a route handler was given. */
const llmsRuntime = (
  runtime: RuntimeSite,
  context: HandlerContext | undefined,
): RuntimeSite | HandlerContext | undefined =>
  "origin" in runtime || "indexable" in runtime ? runtime : context;

/** `GET /llms.txt`: graph-derived links to rendered and explicitly grouped Markdown pages. */
export function llmsTxt({ sections = [], ...runtime }: LlmsTxtOptions = {}): (
  context?: HandlerContext,
) => Response {
  return (context) =>
    llmsResponse([
      llmsSection(llmsRuntime(runtime, context)).trimEnd(),
      ...sections.map((section) => section.trim()),
    ]);
}

export interface LlmsFullTxtOptions extends LlmsTxtOptions {
  /**
   * Most bytes of page text to include, 5,000,000 by default. Pages past it are linked instead, so
   * the file still names every page.
   */
  readonly maxBytes?: number | undefined;
}

/**
 * `GET /llms-full.txt`: the Markdown twin of every page llms.txt lists, in the same order. It reads
 * each twin through `withMarkdown`, one at a time, so prerender it on all but small sites.
 */
export function llmsFullTxt({
  sections = [],
  maxBytes = 5_000_000,
  ...runtime
}: LlmsFullTxtOptions = {}): (context: HandlerContext) => Promise<Response> {
  return async (context) => {
    const readTwin = twinReaders.get(context.request);
    if (readTwin === undefined)
      throw new Error(
        "llmsFullTxt reads twins through the server entry: export withMarkdown(handler) from src/server.ts, and pass its request on to Start.",
      );
    const origin = llmsOrigin(llmsRuntime(runtime, context));
    const pages = llmsGroups(llmsPages()).flatMap(([, entries]) => entries);
    const twins: Array<string> = [];
    let bytes = 0;
    for (const { document } of pages) {
      const response = await readTwin(document.path);
      const text = await response.text();
      if (!response.ok)
        throw new Error(
          `llms-full.txt: ${twinPath(document.path)} returned ${response.status}, so ${document.path} has no Markdown twin to include`,
        );
      bytes += new TextEncoder().encode(text).byteLength;
      if (bytes > maxBytes) break;
      twins.push(text.trim());
    }
    const rest = pages.slice(twins.length);
    return llmsResponse([
      twins.join("\n\n---\n\n"),
      rest.length === 0 ? "" : `# More pages\n\n${llmsMarkdown(rest, origin).trimEnd()}`,
      ...sections.map((section) => section.trim()),
    ]);
  };
}
