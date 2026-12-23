/**
 * `pagegraph/tanstack-start/languages/server` — the request half of `pagegraph({ languages })`.
 */

import { alternates, defaultLanguage, drafts, languages, twins } from "virtual:pagegraph/languages";

import { languageAlternates } from "../../core/inspect-html";
import { hasNoindex } from "../../core/projections";
import type { PageCopy } from "../../languages/locale-file";
import { joinLanguage, pagePath, routerBase, splitLanguage } from "../../languages/paths";
import { readingRuntime } from "../../languages/runtime";
import { COPY_CAPTURE_PATH } from "./copy-path";
import { readCopy } from "./reader";

type Fetch<Args extends ReadonlyArray<unknown>> = (
  request: Request,
  ...args: Args
) => Response | Promise<Response>;

const capturing = (): boolean =>
  import.meta.env?.DEV ||
  (typeof process !== "undefined" && process.env.TSS_PRERENDERING === "true");

/** Render a page in English through the app's own handler and keep the messages it used. */
async function readPage(
  path: string,
  base: string,
  request: Request,
  fetch: (request: Request) => Response | Promise<Response>,
): Promise<PageCopy> {
  const { runtime, messages, problems } = readingRuntime(defaultLanguage);
  const html = await readCopy(runtime, async (headers) => {
    const url = new URL(base + encodeURI(path), request.url);
    const response = await fetch(
      new Request(url, { headers: { accept: "text/html", ...headers }, signal: request.signal }),
    );
    // Suspended content renders while the body streams.
    const body = await response.text();
    if (!response.ok)
      throw new Error(`${path} answered ${response.status} in English: ${body.slice(0, 500)}`);
    return body;
  });
  if (html !== "" && messages().length === 0)
    throw new Error(
      `${path} has no translatable copy. Wrap its text in <T>, and return localizeRouter(router) from getRouter.`,
    );
  return { path, messages: messages(), problems: [...problems(), ...headProblems(path, html)] };
}

const ROBOTS = /<meta(?=[^>]*\bname="robots")[^>]*\bcontent="([^"]*)"/;
const isNoindex = (html: string): boolean => hasNoindex(ROBOTS.exec(html)?.[1]);

/** An indexable page's head must name its published versions, or their links go unanswered. */
function headProblems(path: string, html: string): ReadonlyArray<string> {
  const published = Object.hasOwn(alternates, path) ? Object.keys(alternates[path] ?? {}) : [];
  const linked = new Set(languageAlternates(html).map(({ language }) => language));
  return isNoindex(html) || published.every((language) => linked.has(language))
    ? []
    : [
        "its head does not link to its other languages. Render it with seo.head or seo.seoHead from createSeo()",
      ];
}

const errorResponse = (cause: unknown): Response => {
  const message = `Languages: ${cause instanceof Error ? cause.message : String(cause)}`;
  return new Response(message, {
    status: 500,
    headers: { "x-pagegraph-error": encodeURIComponent(message), "cache-control": "no-store" },
  });
};

/** A static file carries no response header, so its HTML must say `noindex` itself. */
async function requireNoindex(path: string, response: Response): Promise<Response> {
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return response;
  const html = await response.text();
  if (isNoindex(html)) return new Response(html, response);
  return errorResponse(new Error(`${path} is a draft but its head allows indexing`));
}

/**
 * Wrap the Start handler to serve translated pages:
 *
 * ```ts
 * // src/server.ts
 * export default withLanguages(handler);
 * ```
 *
 * It composes with `withMarkdown` in either order. A page with no translation redirects to its
 * English URL. Draft languages answer `noindex`.
 */
export function withLanguages<Args extends ReadonlyArray<unknown>>(app: {
  readonly fetch: Fetch<Args>;
}): { readonly fetch: (request: Request, ...args: Args) => Promise<Response> } {
  const fetch = async (request: Request, ...args: Args): Promise<Response> => {
    if (!import.meta.env?.PAGEGRAPH_LANGUAGE) return app.fetch(request, ...args);
    const base = routerBase();
    const url = new URL(request.url);
    const pathname = url.pathname.slice(base.length);

    if (pagePath(pathname) === COPY_CAPTURE_PATH) {
      if (!capturing()) return new Response("Not found", { status: 404 });
      try {
        const paths = [...new Set(Object.values(languages).flatMap(Object.keys))].sort();
        const pages: Array<PageCopy> = [];
        for (const path of paths)
          pages.push(await readPage(path, base, request, (page) => app.fetch(page, ...args)));
        return Response.json({ pages }, { headers: { "cache-control": "no-store" } });
      } catch (cause) {
        return errorResponse(cause);
      }
    }

    const requested = splitLanguage(pathname, languages);
    if (requested === undefined) return app.fetch(request, ...args);
    const pages = languages[requested.language] ?? {};
    const isDraft = drafts.includes(requested.language);
    const isTwin = twins.includes(pagePath(pathname));
    if (!isTwin && !Object.hasOwn(pages, pagePath(requested.pathname)))
      // Temporary: the page may be translated later.
      return new Response(null, {
        status: 307,
        // One leading slash, so `/es//host` cannot leave the site.
        headers: { location: `${base}${requested.pathname.replace(/^\/+/, "/")}${url.search}` },
      });
    const response = await app.fetch(request, ...args);
    if (!isDraft) return response;
    const translated = new Response(response.body, response);
    translated.headers.set("x-robots-tag", "noindex");
    return typeof process !== "undefined" && process.env.TSS_PRERENDERING === "true"
      ? requireNoindex(joinLanguage(requested.language, requested.pathname), translated)
      : translated;
  };
  return { fetch };
}
