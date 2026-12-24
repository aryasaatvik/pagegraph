import { describe, expect, it } from "vitest";

import {
  checkGraph,
  checkRenderedLanguages,
  checkRobotsAccess,
  checkSitemapDrafts,
  graphFromJson,
  graphToJson,
  pageVersions,
  renderedCheckTargets,
  renderSitemap,
  type RenderedDocument,
  type RouteSeo,
  type SeoGraph,
  type SeoNode,
  type SeoTranslation,
} from "../../src/core";

const origin = "https://example.com";
const sitemap = { priority: 0.5, changeFrequency: "monthly" } as const;

const node = (
  path: string,
  policy: Partial<RouteSeo> = {},
  title = `Title of ${path}`,
): SeoNode => ({
  path,
  kind: "page",
  source: "route",
  policy: { kind: "page", sitemap, ...policy },
  head: {
    title,
    description: `Everything a visitor needs to know about ${path}, in one place.`,
    image: { url: "https://example.com/og.png" },
    ...(typeof policy.head !== "object" || policy.head.canonicalPath === undefined
      ? {}
      : { canonicalPath: policy.head.canonicalPath }),
  },
});
const translation = (
  language: string,
  source: string,
  status: "draft" | "live",
  title = `${language} title of ${source}`,
): SeoTranslation => ({
  path: source === "/" ? `/${language}` : `/${language}${source}`,
  source,
  language,
  status,
  title,
  description: `${language}: everything a visitor needs to know about ${source}, in one place.`,
});

/** German is live and Spanish is a draft; `/about` has no translation. */
const nodes = [node("/"), node("/pricing"), node("/about"), node("/members/$token")];
const localized = (
  extra: ReadonlyArray<SeoNode> = [],
  translations: ReadonlyArray<SeoTranslation> = [],
): SeoGraph => ({
  nodes: new Map([...nodes, ...extra].map((page) => [page.path, page])),
  edges: [],
  languages: {
    default: "en",
    translations: [
      translation("de", "/", "live"),
      translation("de", "/pricing", "live"),
      translation("es", "/pricing", "draft"),
      ...translations,
    ],
  },
});
const rules = (graph: SeoGraph) =>
  checkGraph(graph).map(({ rule, path }) => `${rule} ${path ?? ""}`);

describe("the sitemap of a localized site", () => {
  it("lists live translations with every version, and nothing about drafts", () => {
    const xml = renderSitemap(localized(), { origin, indexable: true });
    expect([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(([, url]) => url)).toEqual([
      `${origin}/`,
      `${origin}/de`,
      `${origin}/about`,
      `${origin}/pricing`,
      `${origin}/de/pricing`,
    ]);
    const entries = xml.split("<url>").slice(1);
    const links = (entry: string | undefined) =>
      [...(entry ?? "").matchAll(/hreflang="(.*?)" href="(.*?)"/g)].map(([, ...link]) => link);
    const versions = [
      ["en", `${origin}/pricing`],
      ["de", `${origin}/de/pricing`],
      ["x-default", `${origin}/pricing`],
    ];
    expect(links(entries[3])).toEqual(versions);
    expect(links(entries[4])).toEqual(versions);
    expect(links(entries[2])).toEqual([]);
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    expect(xml).not.toContain("/es");
  });

  it("is unchanged while every translation is a draft", () => {
    const { languages: _languages, ...english } = localized();
    const drafts: SeoGraph = {
      ...english,
      languages: { default: "en", translations: [translation("es", "/pricing", "draft")] },
    };
    const config = { origin, indexable: true };
    expect(renderSitemap(drafts, config)).toBe(renderSitemap(english, config));
  });

  it.each([
    ["noindex", { robots: "noindex, follow" }],
    ["a redirect", { redirectTo: "/" }],
    ["canonical elsewhere", { head: { title: "", description: "", canonicalPath: "/pricing" } }],
  ])("gives a page that is %s no alternates", (_name, policy) => {
    const graph = localized([node("/other", policy)], [translation("de", "/other", "live")]);
    expect(pageVersions(graph, "/other")).toEqual([]);
    expect(renderSitemap(graph, { origin, indexable: true })).not.toContain("/de/other");
  });

  it("survives the trip into a deployment", () => {
    const graph = localized();
    const restored = graphFromJson(JSON.parse(JSON.stringify(graphToJson(graph))) as never);
    expect(renderSitemap(restored, { origin, indexable: true })).toBe(
      renderSitemap(graph, { origin, indexable: true }),
    );
  });
});

describe("graph checks on a localized site", () => {
  it("allows one title in two languages and reports it twice in one", () => {
    const shared = localized(
      [node("/plans", {}, "Our plans")],
      [translation("de", "/plans", "live", "Our plans")],
    );
    expect(rules(shared).filter((rule) => rule.startsWith("duplicate"))).toEqual([]);
    const repeated = localized(
      [node("/plans"), node("/offers")],
      [
        translation("de", "/plans", "live", "Unsere Preise"),
        translation("de", "/offers", "live", "Unsere Preise"),
        translation("es", "/plans", "draft", "Nuestros precios"),
        translation("es", "/offers", "draft", "Nuestros precios"),
      ],
    );
    expect(rules(repeated).filter((rule) => rule.startsWith("duplicate"))).toEqual([
      "duplicate-title /de/plans",
      "duplicate-title /de/offers",
    ]);
  });

  it("reports a page declared at a translation's URL, and the draft it would publish", () => {
    const [finding, ...rest] = checkGraph(localized([node("/es/pricing")])).filter(
      ({ severity }) => severity === "structural",
    );
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ rule: "declared-translation", path: "/es/pricing" });
    expect(finding?.message).toContain("puts that draft in the sitemap");
  });

  it("holds robots.txt to translated sitemap URLs", () => {
    const blocked = checkRobotsAccess(localized(), "User-agent: *\nAllow: /\nDisallow: /de\n");
    expect(blocked.map(({ path }) => path)).toEqual(["/de", "/de/pricing"]);
  });
});

/** A page as `seo.head` renders it; tests replace one part. */
const versions = { en: "/pricing", de: "/de/pricing", "x-default": "/pricing" };
const render = (
  path: string,
  {
    lang = path.startsWith("/de") ? "de" : path.startsWith("/es") ? "es" : "en",
    canonical = path,
    alternates = versions as Record<string, string>,
    robots,
  }: {
    readonly lang?: string;
    readonly canonical?: string;
    readonly alternates?: Record<string, string>;
    readonly robots?: string;
  } = {},
): RenderedDocument => ({
  path,
  ok: true,
  finalPath: path,
  html: `<!DOCTYPE html><html lang="${lang}"><head><title>Pricing</title><meta name="description" content="Pricing"/>${
    robots === undefined ? "" : `<meta name="robots" content="${robots}"/>`
  }<link rel="canonical" href="${origin}${canonical}"/>${Object.entries(alternates)
    .map(([name, href]) => `<link rel="alternate" hrefLang="${name}" href="${origin}${href}"/>`)
    .join("")}</head><body><main><h1>Pricing</h1></main></body></html>`,
});
const draft = render("/es/pricing", { alternates: {}, robots: "noindex" });
const judge = (...documents: ReadonlyArray<RenderedDocument>) =>
  checkRenderedLanguages(localized(), documents).map(({ rule, path }) => `${rule} ${path}`);

describe("rendered checks on a localized site", () => {
  it("fetches translations of every page it fetches", () => {
    expect(renderedCheckTargets(localized())).toEqual([
      "/",
      "/pricing",
      "/about",
      "/de",
      "/de/pricing",
      "/es/pricing",
    ]);
  });

  it("accepts reciprocal versions and an unlinked draft", () => {
    expect(
      judge(render("/pricing"), render("/de/pricing"), draft, render("/about", { alternates: {} })),
    ).toEqual([]);
  });

  it.each([
    [
      "a version that does not link back",
      [render("/pricing"), render("/de/pricing", { alternates: {} })],
      ["one-sided-alternate /de/pricing"],
    ],
    [
      "a missing x-default",
      [render("/pricing", { alternates: { en: "/pricing", de: "/de/pricing" } })],
      ["one-sided-alternate /pricing"],
    ],
    [
      "a page linked as a version of another",
      [
        render("/about", { alternates: {} }),
        render("/pricing", { alternates: { ...versions, fr: "/about" } }),
      ],
      ["one-sided-alternate /about"],
    ],
    [
      "a live page that links to a draft",
      [render("/pricing", { alternates: { ...versions, es: "/es/pricing" } }), draft],
      ["draft-in-alternates /pricing"],
    ],
    [
      "a draft that links to live pages",
      [render("/es/pricing", { robots: "noindex" })],
      ["draft-in-alternates /es/pricing"],
    ],
    [
      "a draft that allows indexing",
      [render("/es/pricing", { alternates: {} })],
      ["rendered-robots-mismatch /es/pricing"],
    ],
    [
      "a live page that is noindex",
      [render("/de/pricing", { robots: "noindex" })],
      ["rendered-robots-mismatch /de/pricing"],
    ],
    [
      "a translation canonical to English",
      [render("/de/pricing", { canonical: "/pricing" })],
      ["rendered-canonical-mismatch /de/pricing"],
    ],
    [
      "a translation that keeps lang=en",
      [render("/de/pricing", { lang: "en" })],
      ["rendered-language-mismatch /de/pricing"],
    ],
  ])("reports %s", (_name, documents, expected) => {
    expect(judge(...documents)).toEqual(expected);
  });

  it("names the language a canonical points at", () => {
    const [finding] = checkRenderedLanguages(localized(), [
      render("/de/pricing", { canonical: "/pricing" }),
    ]);
    expect(finding?.message).toContain('is the "en" version, which keeps the "de" one out');
  });

  it("finds drafts a sitemap lists as a page or as an alternate", () => {
    const xml = renderSitemap(localized(), { origin, indexable: true });
    expect(checkSitemapDrafts(localized(), xml)).toEqual([]);
    for (const leak of [
      `<url><loc>${origin}/es/pricing/</loc></url>`,
      `<xhtml:link rel="alternate" hreflang="es" href="${origin}/es/pricing"/>`,
    ])
      expect(checkSitemapDrafts(localized(), xml + leak)).toMatchObject([
        { rule: "draft-in-sitemap", path: "/es/pricing" },
      ]);
  });
});
