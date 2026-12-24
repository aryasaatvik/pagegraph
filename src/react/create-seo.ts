/**
 * The render layer: one route's SEO declaration plus its per-instance content,
 * composed into the meta/link descriptors TanStack Router renders into <head>,
 * with the JSON-LD that page warrants.
 *
 * {@link createSeo} binds the site identity once (see `site.ts`) and returns
 * the bound API, so a route file calls `seoHead(ctx, instance)` and never sees
 * an origin or a brand name.
 */

import type { AnyRouteMatch, MetaDescriptor } from "@tanstack/react-router";

import { applyTitleTemplate, type SeoPageHead } from "../core/declare";

import { resolveOgImage } from "../core/graph";
import { pageUrl } from "../core/page-url";
import { hasNoindex } from "../core/projections";
import { twinPath } from "../markdown/twin";

import { resolveCrumbTrail } from "./breadcrumbs";
import type { JsonLdEntry } from "./json-ld-composition";
import type { SeoConfig } from "./site";
import { createJsonLd, type JsonLd } from "./json-ld";
import { publishedHead, type PublishedHead } from "./published-head";
import { matchLanguage, translator, type LanguageRuntime } from "./language";

/** Structural subset of TanStack's head() ctx — the leaf match plus the full chain. */
export interface SeoHeadCtx {
  matches: ReadonlyArray<AnyRouteMatch>;
  match: AnyRouteMatch;
}

export interface SeoHead {
  meta: NonNullable<AnyRouteMatch["meta"]>;
  links: Array<
    | { rel: "canonical"; href: string }
    /** Another language's version of the page, or `x-default`. */
    | { rel: "alternate"; hrefLang: string; href: string }
    /** The page's Markdown twin, for a route that declares `staticData.markdown`. */
    | { rel: "alternate"; type: "text/markdown"; href: string }
  >;
}

/** The render API, bound to one site identity. */
export interface Seo extends JsonLd {
  seoHead: (ctx: SeoHeadCtx, instance: SeoPageHead) => SeoHead;
  /**
   * `head()` for a static route that declares its head in `staticData.seo.head`:
   *
   * ```ts
   * createFileRoute("/pricing")({
   *   staticData: { seo: { kind: "page", sitemap, head: { title, description, faqs } } },
   *   head: seo.head,
   * })
   * ```
   *
   * The graph, `pageHeads`, and the checks read the same declaration. In another language it
   * translates a declared object's text except its own `jsonLd`, and gives a function its `t`.
   *
   * Generic so TanStack infers nothing from it: a `head` typed with
   * `AnyRouteMatch` would make the route's search and loader types `any`, and
   * that spreads through the route tree.
   */
  head: <Ctx extends SeoHeadCtx>(ctx: Ctx) => SeoHead;
}

/** Strip a trailing slash from a pathname, keeping the root "/" intact. */
function normalizePathname(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

const isTranslated = (match: AnyRouteMatch): boolean => matchLanguage(match)?.reading === false;

/** A live page's rendered twin. A twin written by hand is in the default language only. */
const translatedTwin = (ctx: SeoHeadCtx, pathname: string): string | undefined => {
  const language = matchLanguage(ctx.match);
  const declaring = ctx.matches.findLast(
    (match) =>
      normalizePathname(match.pathname) === pathname && match.staticData.markdown !== undefined,
  );
  return language === undefined || language.draft || declaring?.staticData.markdown !== "rendered"
    ? undefined
    : twinPath(language.path(pathname));
};

/** A static head in the page's language, as declared. */
const translateHead = (head: SeoPageHead, { text }: LanguageRuntime): SeoPageHead => ({
  ...head,
  title: text(head.title),
  description: text(head.description),
  ...(head.ogTitle === undefined ? {} : { ogTitle: text(head.ogTitle) }),
  ...(head.ogDescription === undefined ? {} : { ogDescription: text(head.ogDescription) }),
  ...(head.faqs === undefined
    ? {}
    : {
        faqs: head.faqs.map((faq) => ({
          ...faq,
          question: text(faq.question),
          answer: text(faq.answer),
        })),
      }),
  ...(head.keywords === undefined ? {} : { keywords: head.keywords.map(text) }),
  ...(head.article?.tags === undefined
    ? {}
    : { article: { ...head.article, tags: head.article.tags.map(text) } }),
  ...(head.image?.alt === undefined ? {} : { image: { ...head.image, alt: text(head.image.alt) } }),
  ...(head.service === undefined
    ? {}
    : {
        service: {
          name: text(head.service.name),
          serviceType: text(head.service.serviceType),
          ...(head.service.description === undefined
            ? {}
            : { description: text(head.service.description) }),
        },
      }),
  ...(head.itemList === undefined
    ? {}
    : {
        itemList: {
          name: text(head.itemList.name),
          items: head.itemList.items.map(({ name, url }) => ({ name: text(name), url })),
        },
      }),
  ...(head.breadcrumbs === undefined
    ? {}
    : { breadcrumbs: head.breadcrumbs.map(({ name, path }) => ({ name: text(name), path })) }),
});

export function createSeo(config: SeoConfig): Seo {
  const { origin, site } = config;
  const jsonLd = createJsonLd(config);

  const seoHead = (ctx: SeoHeadCtx, instance: SeoPageHead): SeoHead => {
    const pathname = normalizePathname(ctx.match.pathname);
    let canonical = pageUrl(origin, instance.canonicalPath ?? pathname);
    if (import.meta.env?.PAGEGRAPH_LANGUAGE) {
      const language = matchLanguage(ctx.match);
      if (language !== undefined)
        canonical = pageUrl(origin, language.path(instance.canonicalPath ?? pathname));
      if (language?.draft) instance = { ...instance, robots: "noindex" };
      if (language !== undefined && instance.itemList !== undefined)
        instance = {
          ...instance,
          itemList: {
            ...instance.itemList,
            items: instance.itemList.items.map(({ name, url }) => ({
              name,
              url: language.path(url),
            })),
          },
        };
    }
    const title = applyTitleTemplate(ctx.match.staticData.seo?.titleTemplate, instance.title);
    const resolvedOgTitle = instance.ogTitle ?? title;
    const resolvedOgDescription = instance.ogDescription ?? instance.description;
    const routeSeo = ctx.match.staticData.seo;
    const { article } = instance;
    const image = resolveOgImage(
      {
        path: instance.canonicalPath ?? pathname,
        kind: routeSeo?.kind ?? "page",
        head: {
          title,
          description: instance.description,
          faqs: instance.faqs?.map(({ question, answer }) => ({ question, answer })),
          image:
            instance.image ?? (article?.image === undefined ? undefined : { url: article.image }),
        },
      },
      origin,
      config.ogImage,
    );
    const jsonLdEntries: Array<JsonLdEntry> = [];

    const meta: Array<MetaDescriptor> = [
      { title },
      { name: "description", content: instance.description },
      { property: "og:title", content: resolvedOgTitle },
      { property: "og:description", content: resolvedOgDescription },
      { property: "og:type", content: article ? "article" : "website" },
      { property: "og:url", content: canonical },
      { name: "twitter:card", content: image === undefined ? "summary" : "summary_large_image" },
      { name: "twitter:title", content: resolvedOgTitle },
      { name: "twitter:description", content: resolvedOgDescription },
    ];

    const robots = instance.robots ?? routeSeo?.robots;
    if (robots !== undefined) {
      meta.push({ name: "robots", content: robots });
    }
    let published: PublishedHead | undefined;
    if (import.meta.env?.PAGEGRAPH_LANGUAGE && !hasNoindex(robots)) {
      published = publishedHead(ctx.match, instance.canonicalPath ?? pathname, origin);
      if (published !== undefined) meta.push(...published.meta);
    }

    if (article) {
      if (article.tags?.length) {
        meta.push({ name: "keywords", content: article.tags.join(", ") });
      }
      meta.push(
        { property: "article:published_time", content: article.publishedAt },
        {
          property: "article:modified_time",
          content: article.modifiedAt ?? article.publishedAt,
        },
      );
    }

    if (image !== undefined) {
      meta.push(
        { property: "og:image", content: image.url },
        { name: "twitter:image", content: image.url },
      );
      if (image.width !== undefined)
        meta.push({ property: "og:image:width", content: String(image.width) });
      if (image.height !== undefined)
        meta.push({ property: "og:image:height", content: String(image.height) });
      if (image.alt !== undefined) meta.push({ property: "og:image:alt", content: image.alt });
    }

    if (article) {
      jsonLdEntries.push({
        kind: "article",
        source: "generated",
        document: jsonLd.generateArticleSchema({
          type: article.type,
          // The title without the route's template: a headline carries no site suffix.
          headline: instance.ogTitle ?? instance.title,
          description: instance.description,
          image: image?.url,
          datePublished: article.publishedAt,
          dateModified: article.modifiedAt ?? article.publishedAt,
          author: article.author ?? site.defaultAuthor,
          url: canonical,
        }),
      });
    }

    if (!article && instance.keywords) {
      meta.push({ name: "keywords", content: instance.keywords.join(", ") });
    }

    if (instance.service) {
      jsonLdEntries.push({
        kind: "service",
        source: "generated",
        document: jsonLd.generateServiceSchema({
          name: instance.service.name,
          description: instance.service.description ?? instance.description,
          serviceType: instance.service.serviceType,
        }),
      });
    }

    if (instance.faqs) {
      jsonLdEntries.push({
        kind: "faq",
        source: "generated",
        document: jsonLd.generateFAQPageSchema([...instance.faqs]),
      });
    }

    if (instance.itemList) {
      jsonLdEntries.push({
        kind: "item-list",
        source: "generated",
        document: jsonLd.generateItemListSchema(instance.itemList.name, instance.itemList.items),
      });
    }

    // TanStack accumulates every matched route's head output. Only the current leaf
    // owns the BreadcrumbList; otherwise each parent repeats a progressively stale
    // trail alongside the leaf's canonical trail on nested pages.
    const isLeafMatch = ctx.matches.at(-1)?.id === ctx.match.id;
    const trail = isLeafMatch ? (instance.breadcrumbs ?? resolveCrumbTrail(ctx.matches)) : [];
    if (trail.length >= 2) {
      jsonLdEntries.push({
        kind: "breadcrumb",
        source: "generated",
        document: jsonLd.generateBreadcrumbSchema(
          trail.map((item) => ({
            name: item.name,
            url: import.meta.env?.PAGEGRAPH_LANGUAGE
              ? (matchLanguage(ctx.match)?.path(item.path) ?? item.path)
              : item.path,
          })),
        ),
      });
    }

    if (instance.jsonLd) {
      jsonLdEntries.push(
        ...instance.jsonLd.map((document): JsonLdEntry => ({
          kind: "custom",
          source: "page",
          document,
        })),
      );
    }

    if (import.meta.env?.PAGEGRAPH_LANGUAGE && published !== undefined) {
      for (const { kind, document } of jsonLdEntries)
        if (kind === "article" || kind === "faq")
          Object.assign(document, { inLanguage: published.language });
    }

    for (const document of jsonLd.composeJsonLd(jsonLdEntries, { canonical })) {
      meta.push({ "script:ld+json": document });
    }

    // React's head types (JSX.IntrinsicElements['meta']) model only <meta> attributes;
    // TanStack renders `script:ld+json` entries as JSON-LD <script> tags at runtime. The
    // installed @tanstack/react-router augments leaf head meta to those JSX attributes, so
    // the JSON-LD entries are asserted to it (same pattern as an inline root JSON-LD).
    const head: SeoHead = {
      meta: meta as NonNullable<AnyRouteMatch["meta"]>,
      links: [{ rel: "canonical", href: canonical }],
    };
    // As in the graph, an index route inherits the declaration of a layout at the same URL. The link
    // is root-relative because each deployment serves its own twins, previews included.
    const hasTwin = ctx.matches.some(
      (match) =>
        normalizePathname(match.pathname) === pathname && match.staticData.markdown !== undefined,
    );
    if (import.meta.env?.PAGEGRAPH_LANGUAGE && isTranslated(ctx.match)) {
      const href = translatedTwin(ctx, pathname);
      if (href !== undefined) head.links.push({ rel: "alternate", type: "text/markdown", href });
    } else if (hasTwin)
      head.links.push({ rel: "alternate", type: "text/markdown", href: twinPath(pathname) });
    if (import.meta.env?.PAGEGRAPH_LANGUAGE && published !== undefined)
      head.links.push(...published.links);
    return config.transformHead === undefined ? head : config.transformHead(head);
  };

  const head = <Ctx extends SeoHeadCtx>(ctx: Ctx): SeoHead => {
    const declared = ctx.match.staticData.seo?.head;
    if (declared === undefined) {
      throw new Error(`seo.head needs staticData.seo.head on route ${ctx.match.routeId}`);
    }
    if (typeof declared === "function") return seoHead(ctx, declared(translator(ctx.match)));
    if (import.meta.env?.PAGEGRAPH_LANGUAGE) {
      const language = matchLanguage(ctx.match);
      if (language !== undefined) return seoHead(ctx, translateHead(declared, language));
    }
    return seoHead(ctx, declared);
  };

  return { seoHead, head, ...jsonLd };
}
