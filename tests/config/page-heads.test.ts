import { describe, expect, it, vi } from "vitest";
import { loadPageHeads } from "../../src/config";
import { pageHeads, selectPageHeadNodes } from "../../src/core";
import type { SeoGraph, SeoNode } from "../../src/core/graph";

const node = (path: string): SeoNode => ({
  path,
  kind: "page",
  source: "route",
  policy: { kind: "page", sitemap: false },
  head: { title: "Title", description: "Description" },
});
const site = { origin: "https://example.com", indexable: true, robots: { disallow: [] } };
const graph = (nodes: Array<SeoNode>): SeoGraph => ({
  nodes: new Map(nodes.map((node) => [node.path, node])),
  edges: [],
});

describe("page heads", () => {
  it("selects concrete indexable pages including sitemap-disabled hubs and caller-owned docs", () => {
    const hidden = node("/hidden");
    hidden.policy.robots = "NOINDEX, follow";
    const redirect = node("/redirect");
    redirect.policy.redirectTo = "/page";
    const layout = node("/layout");
    layout.kind = "layout";
    const pages = graph([
      node("/page"),
      node("/docs"),
      node("/docs/api"),
      node("/captured"),
      node("/blog/$slug"),
      hidden,
      redirect,
      layout,
    ]);
    expect(pageHeads(pages, { exclude: ["/docs", "/docs/**", "/captured"] })).toEqual([
      { path: "/page", title: "Title", description: "Description" },
    ]);
    expect(selectPageHeadNodes(pages, { indexable: false }).map((page) => page.path)).toEqual([
      "/page",
      "/docs",
      "/docs/api",
      "/captured",
      "/hidden",
      "/redirect",
    ]);
    expect(pageHeads(graph([node("/docs")]))).toHaveLength(1);
  });
  it.each(["title", "description"] as const)(
    "names the page missing %s and releases the loader",
    async (field) => {
      const page = node("/broken");
      page.head = { ...page.head!, [field]: " " };
      const dispose = vi.fn(async () => {});
      await expect(
        loadPageHeads(async () => ({ graph: graph([page]), site, dispose })),
      ).rejects.toThrow(`/broken: missing ${field}`);
      expect(dispose).toHaveBeenCalledOnce();
      expect(() => pageHeads(graph([{ ...page, head: undefined }]))).toThrow(
        "/broken: missing title",
      );
    },
  );
  it("releases a successful load", async () => {
    const dispose = vi.fn(async () => {});
    expect(
      await loadPageHeads(async () => ({ graph: graph([node("/page")]), site, dispose })),
    ).toHaveLength(1);
    expect(dispose).toHaveBeenCalledOnce();
  });
});
