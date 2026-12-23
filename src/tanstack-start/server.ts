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
import { renderRobots, renderSitemap } from "../core/projections";
import { graphFromJson } from "../core/wire";
import type { SiteRuntime } from "./graph";
import { llmsMarkdown } from "../markdown/llms";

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

/** `GET /robots.txt`: the robots policy on an indexable host, disallow-all otherwise. */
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

/**
 * Generated llms.txt groups, using graph metadata without rendering pages. Links use the
 * `markdown.origin` of an indexable deployment, the given or requested origin of any other, and
 * are root-relative when neither is known.
 */
export function llmsSection(runtime?: RuntimeSite | HandlerContext): string {
  if (markdown === null)
    throw new Error("llmsSection requires pagegraph({ markdown: { origin } }) in vite.config.ts");
  const pages = [...seoGraph().nodes.values()]
    .filter(
      (node) =>
        !node.path.includes("$") && (node.markdown === "rendered" || node.llms !== undefined),
    )
    .map((node) => {
      if (node.head?.title === undefined || node.head.description === undefined)
        throw new Error(
          `Markdown page ${node.path} must declare a graph head with title and description for llms.txt`,
        );
      return {
        document: { path: node.path, title: node.head.title, description: node.head.description },
        ...(node.llms === undefined ? {} : { llms: node.llms }),
      };
    });
  const { origin, indexable } = deployment(runtime);
  return llmsMarkdown(pages, origin ?? (indexable ? markdown.origin : undefined));
}

export interface LlmsTxtOptions extends RuntimeSite {
  readonly sections?: ReadonlyArray<string> | undefined;
}

/** `GET /llms.txt`: graph-derived links to rendered and explicitly grouped Markdown pages. */
export function llmsTxt({ sections = [], ...runtime }: LlmsTxtOptions = {}): (
  context?: HandlerContext,
) => Response {
  const explicit = "origin" in runtime || "indexable" in runtime;
  return (context) =>
    new Response(
      [
        llmsSection(explicit ? runtime : context).trimEnd(),
        ...sections.map((section) => section.trim()),
      ]
        .filter(Boolean)
        .join("\n\n") + "\n",
      {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      },
    );
}
