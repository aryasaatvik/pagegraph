/// <reference types="vite/client" />
import type { AnyRouter } from "@tanstack/react-router";
import { defineHandlerCallback } from "@tanstack/react-router/ssr/server";
import type { Register } from "@tanstack/react-start";
import { createStartHandler, StartServer } from "@tanstack/react-start/server";
import type { RequestHandler, RequestOptions } from "@tanstack/react-start/server";
import { renderToReadableStream } from "react-dom/server";
import { facts, markdown } from "virtual:pagegraph/runtime";

import { liveTranslations } from "../core/languages";
import { isNoindex } from "../core/projections";
import { hashDocument, type PageDocument } from "../markdown/document";
import { documentMarkdown, sectionMarkdown } from "../markdown/markdown";
import { CaptureRequest, createCollector, finishDocument } from "../react/document";
import { twinPath } from "../markdown/twin";
import { matchLanguage } from "../react/language";
import { COPY_CAPTURE_PATH } from "./languages/copy-path";
import { MARKDOWN_CAPTURE_PATH } from "./markdown-path";
import { acceptedFormats, varyOnAccept } from "./negotiate";
import { llmsSection, seoGraph, seoSite } from "./server";
import { twinnedUrl, twinReaders, type TwinnedUrl } from "./twins";

export function markdownPagePaths(): ReadonlyArray<string> {
  return [...seoGraph().nodes.values()]
    .filter((node) => node.markdown === "rendered" && !node.path.includes("$"))
    .map((node) => node.path)
    .sort((a, b) => a.localeCompare(b));
}

function metadata(router: AnyRouter, path: string): { title: string; description: string } {
  const match = router.stores.matches.get().at(-1);
  if (match?.status !== "success")
    throw new Error(`Markdown page ${path}: route did not load successfully`);
  const title = match.meta?.find((entry) => entry !== undefined && "title" in entry)?.title;
  const description = match.meta?.find(
    (entry) => entry !== undefined && "name" in entry && entry.name === "description",
  );
  if (
    typeof title !== "string" ||
    description === undefined ||
    !("content" in description) ||
    typeof description.content !== "string"
  )
    throw new Error(`Markdown page ${path}: head() must declare title and description`);
  return { title, description: description.content };
}

async function capturePage(
  path: string,
  origin: string,
  request: Request,
  options: RequestOptions<Register> | undefined,
): Promise<PageDocument> {
  let document: PageDocument | undefined;
  let failure: unknown;
  const url = new URL(request.url);
  url.pathname = path;
  url.search = "";
  const headers = new Headers({ accept: "text/html" });
  const htmlRequest = new Request(url, { method: "GET", headers, signal: request.signal });
  const render = defineHandlerCallback(async ({ router }) => {
    try {
      const head = metadata(router, path);
      const language = matchLanguage(router.options);
      const collector = createCollector({
        path,
        site: origin,
        ...(facts === undefined ? {} : { facts }),
        ...(language === undefined ? {} : { factText: language.fact }),
      });
      const errors: Array<unknown> = [];
      const stream = await renderToReadableStream(
        <CaptureRequest.Provider value={collector}>
          <StartServer router={router} />
        </CaptureRequest.Provider>,
        {
          signal: request.signal,
          onError: (cause) => {
            errors.push(cause);
          },
        },
      );
      // Only completed HTML determines record order and discards abandoned Suspense fallbacks.
      await stream.allReady;
      const html = await new Response(stream).text();
      if (errors.length > 0) throw errors[0];
      const { hash: _hash, ...captured } = finishDocument(collector, head, html);
      // Preserve human-only content for offline document consumers without adding it to the twin.
      const content = {
        ...captured,
        sections: captured.sections.map((section) => ({
          ...section,
          claimsMarkdown: sectionMarkdown(section, { includeHumans: true }),
        })),
      };
      document = { ...content, hash: hashDocument(content) };
      return new Response(null, { status: 204 });
    } catch (cause) {
      failure = cause;
      return captureFailure(path, cause);
    }
  });
  // App-wired request context is retained; requester headers are not.
  const response = await createStartHandler(render)(htmlRequest, options);
  if (document === undefined)
    throw (
      failure ?? new Error(`Markdown page ${path}: ${response.status} ${await response.text()}`)
    );
  return document;
}

function captureFailure(path: string, cause: unknown): Response {
  const message = `Markdown page ${path}: ${cause instanceof Error ? cause.message : String(cause)}`;
  return new Response(message, {
    status: 500,
    headers: { "x-pagegraph-error": encodeURIComponent(message), "cache-control": "no-store" },
  });
}

/** The build's non-deployed prerender Worker, whose static files are still being written. */
const isPrerendering = (): boolean =>
  typeof process !== "undefined" && process.env.TSS_PRERENDERING === "true";

/** Rendered pages are captured in dev and while prerendering; a deployment serves the files. */
const isCapturing = (): boolean => import.meta.env?.DEV || isPrerendering();

/** Every rendered page's document, for the build to write as twins. */
async function captureBundle(
  origin: string,
  request: Request,
  options: RequestOptions<Register> | undefined,
): Promise<Response> {
  // Validate the graph metadata that production llms.txt serves before persisting captures.
  llmsSection();
  const pages = markdownPagePaths();
  const documents: Array<PageDocument> = [];
  for (const page of pages) documents.push(await capturePage(page, origin, request, options));
  // Claims and stored documents read the default language; a translation is only published.
  const translations: Array<{ path: string; markdown: string }> = [];
  for (const page of pages) {
    for (const { path } of liveTranslations(seoGraph(), page)) {
      const document = await capturePage(path, origin, request, options);
      translations.push({ path, markdown: documentMarkdown(document, origin) });
    }
  }
  const captured = new Set(pages);
  const heads = [...seoGraph().nodes.values()]
    .flatMap((node) => {
      const head = node.head;
      return captured.has(node.path) || node.path.includes("$") || head?.description === undefined
        ? []
        : [{ path: node.path, title: head.title, description: head.description }];
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  return Response.json(
    { origin, documents, heads, ...(translations.length === 0 ? {} : { translations }) },
    { headers: { "cache-control": "no-store" } },
  );
}

const notFound = (): Response => new Response("Not found", { status: 404 });

/** `/__pagegraph/markdown.json` and `/pricing.document.json`: captures, never public. */
async function privateDocument(
  path: string,
  request: Request,
  options: RequestOptions<Register> | undefined,
): Promise<Response> {
  if (!isCapturing() || !isRead(request) || markdown === null) return notFound();
  try {
    if (path === MARKDOWN_CAPTURE_PATH)
      return await captureBundle(markdown.origin, request, options);
    const page = markdownPagePaths().find(
      (candidate) => twinPath(candidate).replace(/\.md$/, ".document.json") === path,
    );
    if (page === undefined) return notFound();
    return Response.json(await capturePage(page, markdown.origin, request, options), {
      headers: { "cache-control": "no-store" },
    });
  } catch (cause) {
    return captureFailure(path, cause);
  }
}

const isRead = (request: Request): boolean => request.method === "GET" || request.method === "HEAD";

/** `withLanguages` answers its own capture, and may be inside this wrapper. */
const isPrivate = (path: string): boolean =>
  path !== COPY_CAPTURE_PATH &&
  (path === "/__pagegraph" || path.startsWith("/__pagegraph/") || path.endsWith(".document.json"));

/** The decoded pathname without its trailing slash; `undefined` when its escapes are malformed. */
const pathOf = (request: Request): string | undefined => {
  try {
    return decodeURIComponent(new URL(request.url).pathname).replace(/\/$/, "");
  } catch {
    return undefined;
  }
};

const discard = (response: Response): void => {
  response.body?.cancel().catch(() => {});
};

/** A copy of `response` with edited headers, and no body when the request is a `HEAD`. */
const respond = (
  request: Request,
  response: Response,
  edit: (headers: Headers) => void = () => {},
): Response => {
  const isHead = request.method === "HEAD";
  if (isHead) discard(response);
  const edited = new Response(isHead ? null : response.body, response);
  edit(edited.headers);
  return edited;
};

/** Files, routes and catch-all pages can all answer a `.md` URL; an HTML page is not a twin. */
const isMarkdown = (response: Response): boolean =>
  response.status === 304 ||
  (response.ok && !(response.headers.get("content-type") ?? "").includes("text/html"));

const accepting = (request: Request, accept: string): Request => {
  const headers = new Headers(request.headers);
  headers.set("accept", accept);
  return new Request(request, { headers });
};

const urlPath = (path: string): string => new URL(path, "https://path.invalid").pathname;

const describeTwin = (headers: Headers, { page, canonical }: TwinnedUrl): void => {
  headers.set("content-type", "text/markdown; charset=utf-8");
  headers.append("link", `<${urlPath(canonical)}>; rel="canonical"`);
  // Markdown has no robots meta tag, so the page's policy travels as a header. An indexable page's
  // twin names its canonical instead: `noindex` here would apply to the page's own URL.
  if (!seoSite().indexable || isNoindex(page)) headers.set("x-robots-tag", "noindex");
};

/**
 * Keep Markdown served at the page's own URL out of shared caches. Some CDNs ignore `Vary: Accept`:
 * they may keep the HTML and the `.md` URL, but would hand this response to a browser.
 */
const keepPrivate = (headers: Headers): void => {
  // Targeted fields such as `CDN-Cache-Control` override `Cache-Control` in the caches they name.
  const targeted = [...headers.keys()].filter(
    (name) => name.endsWith("cdn-cache-control") || name === "surrogate-control",
  );
  for (const name of targeted) headers.delete(name);
  if (!headers.get("cache-control")?.includes("no-store"))
    headers.set("cache-control", "private, no-cache");
};

/** Static files the deployment serves, such as a Cloudflare assets binding. */
export interface StaticAssets {
  fetch(request: Request): Promise<Response>;
}

export interface MarkdownOptions {
  /**
   * The deployment's static files: `env.ASSETS` on Cloudflare. They are tried before the app, so a
   * missing file must be a 404 (not `not_found_handling: "single-page-application"`). Without them
   * a prerendered twin is out of reach, and the page answers with HTML.
   */
  readonly assets?: StaticAssets | undefined;
}

/**
 * Serve each page's Markdown twin at the page's own URL to clients that ask for Markdown:
 *
 * ```ts
 * // src/server.ts
 * import handler from "@tanstack/react-start/server-entry";
 * import { env } from "cloudflare:workers";
 * import { withMarkdown } from "pagegraph/tanstack-start/markdown";
 *
 * export default withMarkdown(handler, { assets: env.ASSETS });
 * ```
 *
 * Only pages the graph gives a twin (`markdown: "rendered"` or `"source"`) negotiate. Everything
 * else, redirects and API routes included, is the app's answer. `app` also serves the twins of
 * `markdown: "source"` pages at `<page>.md`. In dev and in the build's prerender Worker, this
 * captures rendered pages on demand.
 */
export function withMarkdown(
  app: { readonly fetch: RequestHandler<Register> },
  { assets }: MarkdownOptions = {},
): { readonly fetch: RequestHandler<Register> } {
  const fetch = async (request: Request, options?: RequestOptions<Register>): Promise<Response> => {
    const callApp = async (incoming: Request): Promise<Response> => {
      twinReaders.set(incoming, readTwin);
      // Start's optional second parameter becomes required once an app registers a request context.
      return (app.fetch as (request: Request, options?: unknown) => ReturnType<typeof app.fetch>)(
        incoming,
        options,
      );
    };

    const serve = async (incoming: Request): Promise<Response> => {
      if (assets !== undefined && !isPrerendering()) {
        const file = await assets.fetch(incoming);
        if (file.status !== 404) return file;
        discard(file);
      }
      return callApp(incoming);
    };

    /**
     * A page's twin, wherever it comes from, for the client's own headers and query when `asked` is
     * given. The answer to a missing one is not Markdown.
     */
    const fetchTwin = async (
      { page, path }: Pick<TwinnedUrl, "page" | "path">,
      asked?: Request,
    ): Promise<Response> => {
      if (page.markdown === "rendered" && isCapturing() && markdown !== null) {
        try {
          const document = await capturePage(path, markdown.origin, request, options);
          return new Response(documentMarkdown(document, markdown.origin), {
            headers: { "content-type": "text/markdown", "cache-control": "no-store" },
          });
        } catch (cause) {
          return captureFailure(path, cause);
        }
      }
      const headers = new Headers(asked?.headers);
      // Start answers 406 rather than 404 for a missing route unless the client takes anything.
      headers.set("accept", "text/markdown, */*;q=0.1");
      const url = new URL(twinPath(path), request.url);
      if (asked !== undefined) url.search = new URL(asked.url).search;
      return serve(new Request(url, { headers, signal: request.signal }));
    };

    /** Public copies only: the requester's cookies, conditions and query stay out of `llms-full.txt`. */
    const readTwin = async (path: string): Promise<Response> => {
      const page = twinnedUrl(seoGraph(), path)?.page ?? seoGraph().nodes.get(path);
      if (page === undefined) return notFound();
      const twin = await fetchTwin({ page, path });
      if (isMarkdown(twin) || twin.status >= 500) return twin;
      discard(twin);
      return notFound();
    };

    const path = pathOf(request);
    if (path !== undefined && isPrivate(path))
      return respond(request, await privateDocument(path, request, options));
    if (!isRead(request)) return callApp(request);

    const url = path === undefined ? undefined : twinnedUrl(seoGraph(), path);
    if (url === undefined) {
      const response = await serve(request);
      if (response.status !== 406) return response;
      // Start refuses a client that does not take HTML before it matches a route. A redirect or a
      // missing page has no format to refuse, so ask again for what the URL is.
      const html = await callApp(accepting(request, "text/html"));
      const isPage = html.status < 300 || html.status === 406 || html.status >= 500;
      discard(isPage ? html : response);
      return respond(request, isPage ? response : html, varyOnAccept);
    }

    if (url.isTwin) {
      const twin = await fetchTwin(url, request);
      return respond(request, twin, (headers) => {
        if (isMarkdown(twin)) describeTwin(headers, url);
      });
    }

    let hasTwin = true;
    const accept = request.headers.get("accept");
    for (const format of acceptedFormats(accept)) {
      if (format === "html") {
        // Start reads neither `text/*` nor weights, so name the outcome when it would refuse.
        const response = await serve(
          /text\/html|\*\/\*/.test(accept ?? "*/*") ? request : accepting(request, "text/html"),
        );
        return respond(request, response, (headers) => {
          varyOnAccept(headers);
          if (response.ok || response.status === 304)
            headers.append(
              "link",
              `<${urlPath(twinPath(url.path))}>; rel="alternate"; type="text/markdown"`,
            );
        });
      }
      const twin = await fetchTwin(url, request);
      if (isMarkdown(twin))
        return respond(request, twin, (headers) => {
          describeTwin(headers, url);
          varyOnAccept(headers);
          headers.set(
            "content-location",
            `${urlPath(twinPath(url.path))}${new URL(request.url).search}`,
          );
          keepPrivate(headers);
        });
      if (twin.status >= 500) return respond(request, twin, varyOnAccept);
      hasTwin = false;
      discard(twin);
    }
    const formats = hasTwin ? "text/html and text/markdown" : "text/html";
    return respond(
      request,
      new Response(`Not acceptable. This page is available as ${formats}.\n`, {
        status: 406,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      }),
      varyOnAccept,
    );
  };
  return { fetch };
}
