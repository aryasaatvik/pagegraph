/**
 * The published versions of the page a document was rendered for. The server puts them in the
 * router's context and sends them with the page, so both render the same head. Another page reached
 * by a link has none: search engines read documents, and the browser never downloads the site's list.
 */

import type { AnyRouter, MetaDescriptor } from "@tanstack/react-router";

import { pageUrl } from "../core/page-url";
import { defaultLanguage, matchLanguage, type LanguageMatch } from "../react/language";
import { joinLanguage, pagePath } from "./paths";

export interface PublishedPage {
  /** The page's path in the default language. */
  readonly path: string;
  /** Open Graph locale by language, the default language first. */
  readonly locales: Readonly<Record<string, string>>;
}

interface PublishedContext {
  readonly pagegraphPublished?: PublishedPage | undefined;
}

export function setPublished(router: AnyRouter, pagegraphPublished: PublishedPage): void {
  router.options.context = { ...router.options.context, pagegraphPublished };
}

export interface PublishedHead {
  readonly language: string;
  readonly meta: ReadonlyArray<MetaDescriptor>;
  readonly links: ReadonlyArray<{ rel: "alternate"; hrefLang: string; href: string }>;
}

/** Head tags naming every version of the page at `path`; nothing for a draft or a single version. */
export function publishedHead(
  match: LanguageMatch,
  path: string,
  origin: string,
): PublishedHead | undefined {
  const page = (match.context as PublishedContext | undefined)?.pagegraphPublished;
  // A head that names another canonical page is not a version of this one.
  if (page === undefined || pagePath(path) !== page.path) return undefined;
  const language = matchLanguage(match)?.language ?? defaultLanguage();
  const locale = page.locales[language];
  if (locale === undefined) return undefined;
  const languages = Object.keys(page.locales);
  const href = (version: string): string =>
    pageUrl(origin, version === defaultLanguage() ? path : joinLanguage(version, path));
  const others = languages.filter((version) => version !== language);
  return {
    language,
    meta: [
      { property: "og:locale", content: locale },
      ...others.map((version, index) => ({
        // Router keeps one tag per name or property, and an empty name opts the others out of that.
        ...(index === 0 ? {} : { name: "" }),
        property: "og:locale:alternate",
        content: page.locales[version],
      })),
    ],
    links: [
      ...languages.map((version) => ({
        rel: "alternate" as const,
        hrefLang: version,
        href: href(version),
      })),
      { rel: "alternate" as const, hrefLang: "x-default", href: href(defaultLanguage()) },
    ],
  };
}
