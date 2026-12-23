import type { AnyRouter } from "@tanstack/react-router";

import type { LanguagePacket } from "../../languages/router";

/**
 * Serve translated pages: `getRouter = () => localizeRouter(createRouter({ routeTree }))`.
 * An English page only checks whether the server sent a language.
 */
export function localizeRouter<Router extends AnyRouter>(router: Router): Router {
  if (!import.meta.env?.PAGEGRAPH_LANGUAGE) return router;
  const { hydrate } = router.options;
  router.options.hydrate = async (data: { readonly pagegraph?: LanguagePacket } | undefined) => {
    if (data?.pagegraph !== undefined)
      await (await import("../../languages/browser")).startLanguage(router, data.pagegraph);
    await hydrate?.(data as never);
  };
  return router;
}
