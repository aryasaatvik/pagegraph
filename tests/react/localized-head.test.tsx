import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  HeadContent,
  RouterContextProvider,
} from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { languageAlternates } from "../../src/core/inspect-html";
import { messageId, templateTree } from "../../src/languages/message";
import { setPublished } from "../../src/languages/published";
import { bindLanguage } from "../../src/languages/router";
import { createSeo, pageLanguage, translator } from "../../src/react";

const origin = "https://example.com";
const seo = createSeo({
  origin,
  site: {
    name: "Example",
    logo: "/logo.png",
    publisherLogo: "/logo.png",
    defaultImage: "/og.png",
    defaultAuthor: { name: "Example" },
  },
  organization: { description: "Example.", sameAs: [] },
});

const translations: Record<string, string> = {
  Pricing: "Preise",
  "What plans cost.": "Was Tarife kosten.",
  "Can I cancel?": "Kann ich kündigen?",
  Yes: "Ja",
  "Icon export": "Symbolexport",
  Software: "Software",
  "Our plans": "Unsere Tarife",
  Team: "Teamtarif",
  Home: "Startseite",
  "A chart": "Ein Diagramm",
  "A guide": "Ein Leitfaden",
  "From ${price}": "Ab {price} $",
  icons: "Symbole",
};
const messages = Object.fromEntries(
  Object.entries(translations).map(([text, translation]) => [
    messageId(templateTree(text)).slice(0, 16),
    translation,
  ]),
);

/** What a visitor's document contains, for a site in English, live German and draft Spanish. */
const visit = async (
  url: string,
  {
    translated = ["/", "/pricing", "/guide"],
    locales = { en: "en_US", de: "de_DE" },
  }: { translated?: Array<string>; locales?: Record<string, string> } = {},
) => {
  const root = createRootRoute({ staticData: { seo: { kind: "page", crumb: "Home" } } });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    staticData: {
      seo: { kind: "page", head: { title: "Pricing", description: "What plans cost." } },
    },
    head: seo.head,
  });
  const pricing = createRoute({
    getParentRoute: () => root,
    path: "/pricing",
    staticData: {
      markdown: "rendered",
      seo: {
        kind: "page",
        crumb: "Pricing",
        head: {
          title: "Pricing",
          description: "What plans cost.",
          keywords: ["icons", "Pricing"],
          image: { url: "/chart.png", alt: "A chart" },
          faqs: [{ question: "Can I cancel?", answer: "Yes" }],
          service: { name: "Icon export", serviceType: "Software" },
          itemList: { name: "Our plans", items: [{ name: "Team", url: "/guide" }] },
        },
      },
    },
    head: seo.head,
  });
  const guide = createRoute({
    getParentRoute: () => root,
    path: "/guide",
    head: (ctx) =>
      seo.seoHead(ctx, {
        title: translator(ctx.match)("A guide"),
        description: "What plans cost.",
        article: { publishedAt: "2026-01-02" },
      }),
  });
  const offer = createRoute({
    getParentRoute: () => root,
    path: "/offer",
    staticData: {
      seo: {
        kind: "page",
        head: (t) => ({
          title: t("Pricing"),
          description: t("From ${price}", { price: 1200 }),
          jsonLd: [
            {
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              name: "Example",
              description: t("A guide"),
            },
          ],
        }),
      },
    },
    head: seo.head,
  });
  const hidden = createRoute({
    getParentRoute: () => root,
    path: "/hidden",
    head: (ctx) => seo.seoHead(ctx, { title: "Hidden", description: "", robots: "none" }),
  });
  const member = createRoute({
    getParentRoute: () => root,
    path: "/members/$token",
    head: (ctx) => seo.seoHead(ctx, { title: "Private", description: "", robots: "noindex" }),
  });
  const router = createRouter({
    routeTree: root.addChildren([home, pricing, guide, offer, hidden, member]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const [, language] = /^\/(de|es)(?=\/|\?|$)/.exec(url) ?? [];
  const path =
    new URL(url, origin).pathname.replace(/^\/(de|es)(?=\/|$)/, "").replace(/(.)\/$/, "$1") || "/";
  if (translated.includes(path) && language !== "es") setPublished(router, { path, locales });
  if (language !== undefined)
    bindLanguage(
      router,
      { language, draft: language === "es", messages },
      Object.fromEntries(translated.map((page) => [page, async () => ({ default: messages })])),
    );
  await router.load();
  const html = renderToStaticMarkup(
    <RouterContextProvider router={router}>
      <head>
        <HeadContent />
      </head>
    </RouterContextProvider>,
  );
  const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(
    ([, json = ""]) => JSON.parse(json) as Record<string, unknown>,
  );
  const property = (name: string) =>
    [...html.matchAll(new RegExp(`property="${name}" content="([^"]*)"`, "g"))].map(
      ([, content]) => content,
    );
  return {
    html,
    jsonLd,
    property,
    canonical: /rel="canonical" href="([^"]*)"/.exec(html)?.[1],
    alternates: languageAlternates(html).map(({ language: name, href }) => [name, href]),
  };
};

beforeEach(() => void vi.stubEnv("PAGEGRAPH_LANGUAGE", "en"));
afterEach(() => void vi.unstubAllEnvs());

it.each([
  ["/pricing?utm_source=mail", "/pricing", "/pricing", "en_US", "de_DE"],
  ["/de/pricing?utm_source=mail", "/pricing", "/de/pricing", "de_DE", "en_US"],
  ["/", "/", "/", "en_US", "de_DE"],
  ["/de?ref=mail", "/", "/de", "de_DE", "en_US"],
])(
  "%s names itself and every version, without the query",
  async (url, page, own, locale, other) => {
    const head = await visit(url);
    expect(head.canonical).toBe(origin + own);
    expect(head.property("og:url")).toEqual([origin + own]);
    expect(head.alternates).toEqual([
      ["en", origin + page],
      ["de", `${origin}/de${page === "/" ? "" : page}`],
      ["x-default", origin + page],
    ]);
    expect(head.property("og:locale")).toEqual([locale]);
    expect(head.property("og:locale:alternate")).toEqual([other]);
    expect(head.html).not.toContain("noindex");
  },
);

it("keeps every og:locale:alternate that the router would merge", async () => {
  const head = await visit("/de/pricing", {
    locales: { en: "en_US", de: "de_DE", fr: "fr_FR", ja: "ja_JP" },
  });
  expect(head.property("og:locale:alternate")).toEqual(["en_US", "fr_FR", "ja_JP"]);
});

it("translates structured data and links it to the German pages", async () => {
  const { html, jsonLd } = await visit("/de/pricing");
  expect(html).toContain('<meta property="og:image:alt" content="Ein Diagramm"/>');
  const byType = Object.fromEntries(jsonLd.map((entry) => [entry["@type"], entry]));
  expect(byType["FAQPage"]).toMatchObject({
    inLanguage: "de",
    mainEntity: [{ name: "Kann ich kündigen?", acceptedAnswer: { text: "Ja" } }],
  });
  expect(byType["Service"]).toMatchObject({ name: "Symbolexport", serviceType: "Software" });
  expect(byType["Service"]).not.toHaveProperty("inLanguage");
  expect(byType["ItemList"]).toMatchObject({
    name: "Unsere Tarife",
    itemListElement: [{ name: "Teamtarif", url: `${origin}/de/guide` }],
  });
  expect(byType["BreadcrumbList"]).toMatchObject({
    itemListElement: [
      { name: "Startseite", item: `${origin}/de` },
      { name: "Preise", item: `${origin}/de/pricing` },
    ],
  });
});

it("gives an article its language, in both", async () => {
  const [english, german] = [await visit("/guide"), await visit("/de/guide")];
  expect(english.jsonLd).toMatchObject([{ "@type": "Article", inLanguage: "en" }]);
  expect(german.jsonLd).toMatchObject([
    { "@type": "Article", inLanguage: "de", headline: "Ein Leitfaden" },
  ]);
});

it("advertises the German twin on the German page only", async () => {
  const twins = async (url: string) =>
    [...(await visit(url)).html.matchAll(/type="text\/markdown" href="([^"]*)"/g)].map(
      ([, href]) => href,
    );
  expect(await twins("/pricing")).toEqual(["/pricing.md"]);
  expect(await twins("/de/pricing")).toEqual(["/de/pricing.md"]);
  expect(await twins("/es/pricing")).toEqual([]);
});

it("publishes nothing about a draft", async () => {
  const head = await visit("/es/pricing");
  expect(head.html).toContain('<meta name="robots" content="noindex"/>');
  expect(head.canonical).toBe(`${origin}/es/pricing`);
  expect(head.alternates).toEqual([]);
  expect(head.html).not.toMatch(/og:locale|inLanguage/);
});

it("offers no versions of a page its head keeps out of search", async () => {
  const head = await visit("/hidden", { translated: ["/hidden"] });
  expect(head.html).toContain('content="none"');
  expect(head.alternates).toEqual([]);
  expect(head.html).not.toContain("og:locale");
});

it("keeps a private page without alternates", async () => {
  const head = await visit("/members/a%20b");
  expect(head.html).toContain("noindex");
  expect(head.alternates).toEqual([]);
});

it("leaves a page in one language as it was", async () => {
  const head = await visit("/pricing", { translated: [] });
  vi.stubEnv("PAGEGRAPH_LANGUAGE", "");
  expect(head.html).toBe((await visit("/pricing", { translated: [] })).html);
});

it("words a head function in the page's language, with its values and structured data", async () => {
  const translated = ["/offer"];
  const english = await visit("/offer", { translated });
  expect(english.html).toContain('name="description" content="From $1,200"');
  expect(english.jsonLd).toContainEqual(expect.objectContaining({ description: "A guide" }));
  const german = await visit("/de/offer", { translated });
  expect(german.html).toContain("<title>Preise</title>");
  expect(german.html).toContain('name="description" content="Ab 1.200 $"');
  expect(german.jsonLd).toContainEqual(
    expect.objectContaining({ name: "Example", description: "Ein Leitfaden" }),
  );
});

it("translates declared keywords", async () => {
  expect((await visit("/pricing")).html).toContain('name="keywords" content="icons, Pricing"');
  expect((await visit("/de/pricing")).html).toContain('name="keywords" content="Symbole, Preise"');
});

it("names the language of a match, and the default without one", () => {
  expect(pageLanguage({})).toBe("en");
  expect(pageLanguage({ context: { pagegraph: { language: "de" } } })).toBe("de");
});
