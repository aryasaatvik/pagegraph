import type { AnyRouter } from "@tanstack/react-router";

import { setPublished } from "../../languages/published";
import type { PagePacket } from "../../languages/router";

/**
 * Serve translated pages: `getRouter = () => localizeRouter(createRouter({ routeTree }))`.
 * An English page only checks whether the server sent a language.
 */
export function localizeRouter<Router extends AnyRouter>(router: Router): Router {
  if (!import.meta.env?.PAGEGRAPH_LANGUAGE) return router;
  const { hydrate } = router.options;
  router.options.hydrate = async (data: { readonly pagegraph?: PagePacket } | undefined) => {
    const { translation, published } = data?.pagegraph ?? {};
    if (published !== undefined) setPublished(router, published);
    if (translation !== undefined)
      await (await import("../../languages/browser")).startLanguage(router, translation);
    await hydrate?.(data as never);
  };
  return router;
}
