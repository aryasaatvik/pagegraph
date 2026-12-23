/** Which URLs are a page and which are its Markdown twin, and how a route handler reads a twin. */

import type { SeoGraph, SeoNode } from "../core/graph";
import { twinPath } from "../markdown/twin";

export interface TwinnedUrl {
  readonly page: SeoNode;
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
      pages.flatMap((page): ReadonlyArray<[string, TwinnedUrl]> => [
        [page.path, { page, isTwin: false }],
        [twinPath(page.path), { page, isTwin: true }],
      ]),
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
