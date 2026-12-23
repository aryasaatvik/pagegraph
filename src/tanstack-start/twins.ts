/** Which URLs are a page and which are its Markdown twin, and how a route handler reads a twin. */

import type { SeoGraph, SeoNode } from "../core/graph";
import { liveTranslations } from "../core/languages";
import { twinPath } from "../markdown/twin";

export interface TwinnedUrl {
  readonly page: SeoNode;
  /** The page's public path, such as `/es/pricing` for its live Spanish version. */
  readonly path: string;
  /** The path the page names as canonical. */
  readonly canonical: string;
  /** Whether the URL is the twin's own (`/pricing.md`) rather than the page's (`/pricing`). */
  readonly isTwin: boolean;
}

const indexes = new WeakMap<SeoGraph, ReadonlyMap<string, TwinnedUrl>>();

/** The page behind a decoded pathname without its trailing slash, when that page has a twin. */
export function twinnedUrl(graph: SeoGraph, path: string): TwinnedUrl | undefined {
  let index = indexes.get(graph);
  if (index === undefined) {
    const pages = [...graph.nodes.values()].filter(
      (node) =>
        node.markdown !== undefined &&
        node.policy.redirectTo === undefined &&
        !node.path.includes("$"),
    );
    index = new Map(
      pages.flatMap((page): ReadonlyArray<[string, TwinnedUrl]> => {
        const canonical = page.head?.canonicalPath ?? page.path;
        const versions = [{ page, path: page.path, canonical }];
        // A twin written by hand has no translation.
        if (page.markdown === "rendered")
          for (const { path, language } of liveTranslations(graph, page.path))
            versions.push({
              page,
              path,
              canonical:
                liveTranslations(graph, canonical).find((other) => other.language === language)
                  ?.path ?? canonical,
            });
        return versions.flatMap((version): ReadonlyArray<[string, TwinnedUrl]> => [
          [version.path, { ...version, isTwin: false }],
          [twinPath(version.path), { ...version, isTwin: true }],
        ]);
      }),
    );
    indexes.set(graph, index);
  }
  return index.get(path === "" ? "/" : path);
}

/** Reads the public twin of a page, for the request it was registered with. */
export type TwinReader = (path: string) => Promise<Response>;

/**
 * Start hands a route handler the request the server entry was given, so `withMarkdown` registers
 * each request's reader here for `llmsFullTxt`.
 */
export const twinReaders = new WeakMap<Request, TwinReader>();
