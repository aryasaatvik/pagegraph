/**
 * `pagegraph/tanstack-start/languages` — the router half of `pagegraph({ languages })`. Browsers
 * resolve `client.ts` instead, which keeps this code out of English pages.
 */

import type { AnyRouter } from "@tanstack/react-router";
import { getRequest } from "@tanstack/react-start/server";
import { alternates, drafts, languages } from "virtual:pagegraph/languages";

import { routerBase, pagePath, splitLanguage } from "../../languages/paths";
import { setPublished, type PublishedPage } from "../../languages/published";
import {
  bindLanguage,
  setRuntime,
  type LanguagePacket,
  type PagePacket,
} from "../../languages/router";
import { copyReader } from "./reader";

const currentRequest = (): Request | undefined => {
  try {
    return getRequest();
  } catch {
    // A router made outside a request, such as in a script, serves the default language.
    return undefined;
  }
};

const publishedPage = (path: string): PublishedPage | undefined => {
  const locales = Object.hasOwn(alternates, path) ? alternates[path] : undefined;
  return locales && { path, locales };
};

/** Serve translated pages: `getRouter = () => localizeRouter(createRouter({ routeTree }))`. */
export function localizeRouter<Router extends AnyRouter>(router: Router): Router {
  if (!import.meta.env?.PAGEGRAPH_LANGUAGE) return router;
  const request = currentRequest();
  if (request === undefined) return router;
  const pathname = new URL(request.url).pathname.slice(routerBase().length);
  const requested = splitLanguage(pathname, languages);
  const path = pagePath(requested?.pathname ?? pathname);
  const published = publishedPage(path);
  if (published !== undefined) setPublished(router, published);

  const reader = copyReader(request);
  if (reader !== undefined) {
    setRuntime(router, reader);
    return router;
  }
  const pages = requested === undefined ? undefined : languages[requested.language];
  let translation: LanguagePacket | undefined;
  if (requested !== undefined && pages !== undefined && Object.hasOwn(pages, path)) {
    const { language } = requested;
    translation = { language, draft: drafts.includes(language), messages: {} };
    bindLanguage(router, translation, pages);
  }
  if (translation === undefined && published === undefined) return router;

  const pagegraph: PagePacket = {
    ...(translation === undefined ? {} : { translation }),
    ...(published === undefined ? {} : { published }),
  };
  const { dehydrate } = router.options;
  router.options.dehydrate = async () => ({ ...(await dehydrate?.()), pagegraph });
  return router;
}
