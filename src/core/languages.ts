/**
 * Translated versions of the graph's pages. They sit beside the nodes, not among them: a node is a
 * page the app declares, so claims, coverage and link checks keep reading the default language.
 */

import type { SeoGraph, SeoNode } from "./graph";
import { isNoindex } from "./projections";

/** One page in one translated language. */
export interface SeoTranslation {
  /** Public path, e.g. "/es/pricing". */
  readonly path: string;
  /** Path of the default-language page, which is the graph node this translates. */
  readonly source: string;
  readonly language: string;
  /** A draft is `noindex` and never appears in the sitemap, alternates or llms.txt. */
  readonly status: "draft" | "live";
  readonly title?: string | undefined;
  /** The title without its route's `titleTemplate`; absent when they are the same. */
  readonly pageTitle?: string | undefined;
  readonly description?: string | undefined;
}

export interface SeoLanguages {
  /** The language graph nodes are written in. */
  readonly default: string;
  readonly translations: ReadonlyArray<SeoTranslation>;
}

/** One language's URL for a page. */
export interface PageVersion {
  readonly language: string;
  readonly path: string;
}

const indexes = new WeakMap<SeoLanguages, ReadonlyMap<string, ReadonlyArray<SeoTranslation>>>();

/** A page's live translations, in configuration order. */
export function liveTranslations(graph: SeoGraph, source: string): ReadonlyArray<SeoTranslation> {
  if (graph.languages === undefined) return [];
  let index = indexes.get(graph.languages);
  if (index === undefined) {
    const live = new Map<string, Array<SeoTranslation>>();
    for (const translation of graph.languages.translations) {
      if (translation.status !== "live") continue;
      const versions = live.get(translation.source);
      if (versions) versions.push(translation);
      else live.set(translation.source, [translation]);
    }
    index = live;
    indexes.set(graph.languages, index);
  }
  return index.get(source) ?? [];
}

/** Whether search engines may index the page at its own URL. */
const isCanonicalPage = (node: SeoNode): boolean =>
  node.policy.redirectTo === undefined &&
  !isNoindex(node) &&
  (node.head?.canonicalPath === undefined || node.head.canonicalPath === node.path);

/**
 * Every version of a page that search engines may index, the default language first. Each links to
 * all of them. Empty when there is only one, so a page without a live translation has no alternates.
 */
export function pageVersions(graph: SeoGraph, source: string): ReadonlyArray<PageVersion> {
  const node = graph.nodes.get(source);
  const translations = liveTranslations(graph, source);
  if (graph.languages === undefined || node === undefined || translations.length === 0) return [];
  if (!isCanonicalPage(node)) return [];
  return [
    { language: graph.languages.default, path: source },
    ...translations.map(({ language, path }) => ({ language, path })),
  ];
}
