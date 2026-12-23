/** The head tags that connect a page's published language versions. */

import type { MetaDescriptor } from "@tanstack/react-router";

import { pageUrl } from "../core/page-url";
import { joinLanguage, pagePath } from "../languages/paths";
import type { PublishedContext } from "../languages/published";
import { defaultLanguage, matchLanguage, type LanguageMatch } from "./language";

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
