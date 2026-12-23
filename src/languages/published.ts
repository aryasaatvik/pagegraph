/**
 * The published versions of the page a document was rendered for. The server puts them in the
 * router's context and sends them with the page, so both render the same head. Another page reached
 * by a link has none: search engines read documents, and the browser never downloads the site's list.
 *
 * It imports nothing at run time. The browser's router entry loads it, and sharing `react/language`
 * with that entry would split the package's components into their own chunk in every app.
 */

import type { AnyRouter } from "@tanstack/react-router";

export interface PublishedPage {
  /** The page's path in the default language. */
  readonly path: string;
  /** Open Graph locale by language, the default language first. */
  readonly locales: Readonly<Record<string, string>>;
}

export interface PublishedContext {
  readonly pagegraphPublished?: PublishedPage | undefined;
}

export function setPublished(router: AnyRouter, pagegraphPublished: PublishedPage): void {
  router.options.context = { ...router.options.context, pagegraphPublished };
}
