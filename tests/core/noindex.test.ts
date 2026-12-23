import { describe, expect, it } from "vitest";

import { checkGraph } from "../../src/core/checks";
import { renderedCheckTargets } from "../../src/core/content";
import type { RouteSeo } from "../../src/core/declare";
import { buildSeoGraph } from "../../src/core/graph";
import { selectPageHeadNodes } from "../../src/core/page-heads";
import { renderSitemap } from "../../src/core/projections";

const origin = "https://example.com";
const head = { title: "Terms", description: "Terms." };
const sitemap = { priority: 0.5, changeFrequency: "monthly" } as const;

/** One declared page through every reader that treats a page as indexable. */
const read = (seo: Partial<RouteSeo>) => {
  const graph = buildSeoGraph({
    origin,
    routeTree: {
      options: {},
      children: [
        { options: { path: "terms", staticData: { seo: { kind: "page", sitemap, ...seo } } } },
      ],
    },
  });
  return {
    inSitemap: renderSitemap(graph, { origin, indexable: true }).includes(`${origin}/terms`),
    contradicts: checkGraph(graph).some(({ rule }) => rule === "sitemap-noindex-contradiction"),
    hasPageHead: selectPageHeadNodes(graph).length === 1,
    // A noindex page is still fetched, to hold it to its rendered robots meta.
    rendered: renderedCheckTargets(graph),
  };
};
const indexed = {
  inSitemap: true,
  contradicts: false,
  hasPageHead: true,
  rendered: ["/terms"],
};
const noindexed = { ...indexed, inSitemap: false, contradicts: true, hasPageHead: false };

describe("the robots value a page renders", () => {
  it("keeps a page that is noindex only through its head out of the sitemap", () => {
    expect(read({ head })).toEqual(indexed);
    expect(read({ head: { ...head, robots: "noindex, follow" } })).toEqual(noindexed);
    expect(read({ head: { ...head, robots: "none" } })).toEqual(noindexed);
  });

  it("lets the head override the route, as the rendered page does", () => {
    expect(read({ robots: "noindex", head })).toEqual(noindexed);
    expect(read({ robots: "noindex", head: { ...head, robots: "index, follow" } })).toEqual(
      indexed,
    );
  });
});
