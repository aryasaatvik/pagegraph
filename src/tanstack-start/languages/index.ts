/**
 * `pagegraph/tanstack-start/languages` — the router half of `pagegraph({ languages })`. Browsers
 * resolve `client.ts` instead, which keeps this code out of English pages.
 */

import type { AnyRouter } from "@tanstack/react-router";
import { getRequest } from "@tanstack/react-start/server";
import { languages } from "virtual:pagegraph/languages";

import { routerBase, pagePath, splitLanguage } from "../../languages/paths";
import { bindLanguage, setRuntime, type LanguagePacket } from "../../languages/router";
import { copyReader } from "./reader";

const currentRequest = (): Request | undefined => {
  try {
    return getRequest();
  } catch {
    // A router made outside a request, such as in a script, serves the default language.
    return undefined;
  }
};

/** Serve translated pages: `getRouter = () => localizeRouter(createRouter({ routeTree }))`. */
export function localizeRouter<Router extends AnyRouter>(router: Router): Router {
  if (!import.meta.env?.PAGEGRAPH_LANGUAGE) return router;
  const request = currentRequest();
  if (request === undefined) return router;
  const reader = copyReader(request);
  if (reader !== undefined) {
    setRuntime(router, reader);
    return router;
  }
  const { pathname } = new URL(request.url);
  const requested = splitLanguage(pathname.slice(routerBase().length), languages);
  if (requested === undefined) return router;
  const pages = languages[requested.language];
  if (pages === undefined || !Object.hasOwn(pages, pagePath(requested.pathname))) return router;

  const packet: LanguagePacket = { language: requested.language, messages: {} };
  bindLanguage(router, packet, pages);
  const { dehydrate } = router.options;
  router.options.dehydrate = async () => ({ ...(await dehydrate?.()), pagegraph: packet });
  return router;
}
