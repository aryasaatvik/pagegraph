import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  graph: {
    nodes: [
      {
        path: "/pricing",
        kind: "page",
        source: "route",
        policy: { kind: "page", sitemap: { priority: 0.8, changeFrequency: "monthly" } },
        markdown: "rendered",
        head: { title: "Pricing", description: "Plans" },
      },
    ],
    edges: [],
  },
  site: { origin: "https://example.com", indexable: true, robots: { disallow: ["/app"] } },
  markdown: { origin: "https://docs.example.com" },
  facts: undefined,
}));
vi.mock("virtual:pagegraph/runtime", () => runtime);

import { llmsSection, llmsTxt, robotsTxt, sitemapXml } from "../../src/tanstack-start/server";

const DISALLOW_ALL = "User-agent: *\nDisallow: /\n";
const preview = "https://pr-7.preview.dev";
const asked = { request: new Request(`${preview}/robots.txt`) };

it("serves a crawlable robots.txt on a preview origin that asks for it", async () => {
  Object.assign(runtime.site.robots, { crawlWhenNotIndexable: true });
  try {
    expect(await robotsTxt({ origin: preview }).text()).toBe(
      "User-agent: *\nAllow: /\nDisallow: /app\n",
    );
  } finally {
    Object.assign(runtime.site.robots, { crawlWhenNotIndexable: undefined });
  }
});

describe("an indexable build", () => {
  beforeEach(() => {
    runtime.site.indexable = true;
  });

  it("publishes its configured origins as a route handler, whatever host asked", async () => {
    expect(await robotsTxt(asked).text()).toContain("Sitemap: https://example.com/sitemap.xml");
    expect(await sitemapXml(asked).text()).toContain("<loc>https://example.com/pricing</loc>");
    expect(await llmsTxt()(asked).text()).toContain("(https://docs.example.com/pricing.md)");
    expect(await sitemapXml().text()).toContain("<loc>https://example.com/pricing</loc>");
  });

  it("is a closed preview on any other runtime origin", async () => {
    const at = { origin: preview };
    expect(await robotsTxt(at).text()).toBe(DISALLOW_ALL);
    expect(await sitemapXml(at).text()).toContain(`<loc>${preview}/pricing</loc>`);
    expect(await llmsTxt(at)().text()).toContain(`(${preview}/pricing.md)`);
    for (const output of [sitemapXml(at), llmsTxt(at)()])
      expect(await output.text()).not.toContain("example.com");
  });

  it("refuses an unset runtime origin instead of publishing the configured one", () => {
    const unset = { origin: undefined as unknown as string };
    for (const respond of [robotsTxt, sitemapXml, llmsSection])
      expect(() => respond(unset)).toThrow("The runtime origin must be an absolute URL");
    expect(() => llmsTxt(unset)()).toThrow("The runtime origin must be an absolute URL");
  });

  it("stays open on its own origin, and on another one that says it is indexable", async () => {
    expect(await robotsTxt({ origin: "https://example.com/" }).text()).toContain(
      "Sitemap: https://example.com/sitemap.xml",
    );
    const robots = await robotsTxt({ origin: "https://example.de", indexable: true }).text();
    expect(robots).toContain("Sitemap: https://example.de/sitemap.xml");
    expect(robots).toContain("Disallow: /app");
  });
});

describe("a build that is not indexable", () => {
  beforeEach(() => {
    runtime.site.indexable = false;
  });

  it("describes the host that asked instead of the configured origin", async () => {
    expect(await robotsTxt(asked).text()).toBe(DISALLOW_ALL);
    const sitemap = await sitemapXml(asked).text();
    expect(sitemap).toContain(`<loc>${preview}/pricing</loc>`);
    const llms = await llmsTxt()(asked).text();
    expect(llms).toContain(`(${preview}/pricing.md)`);
    expect(sitemap + llms).not.toContain("example.com");
  });

  it("names no origin when it knows none", async () => {
    const sitemap = await sitemapXml().text();
    expect(sitemap).not.toContain("<loc>");
    expect(sitemap).toContain("pass sitemapXml({ origin })");
    expect(llmsSection()).toContain("- [Pricing](/pricing.md): Plans");
  });
});
