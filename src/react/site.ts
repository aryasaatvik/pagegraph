/**
 * Site identity — the values a package cannot know about its host.
 *
 * Bound once through {@link createSeo}, so the ~30 route call sites that render
 * a head never thread an origin or a brand name through their arguments.
 * Everything here is a *value*; the schema construction it feeds lives in
 * `json-ld.ts`.
 */

import type { OgImageResolver } from "../core/graph";
import type { SeoHead } from "./create-seo";
import type { SeoJsonLdConfig } from "./json-ld-composition";

/** Absolute URL for an origin-relative path; an already-absolute URL passes through. */
export function absoluteUrl(origin: string, pathOrUrl: string): string {
  return pathOrUrl.startsWith("http") ? pathOrUrl : `${origin}${pathOrUrl}`;
}

export interface SeoSite {
  /** Brand name: Organization/WebSite `name`, Article publisher, Service provider default. */
  name: string;
  /** Organization `logo`. Origin-relative path or absolute URL. */
  logo: string;
  /** Article `publisher.logo` (Google wants an ImageObject distinct from the brand mark). */
  publisherLogo: string;
  /** Article `image` when the instance declares none. Without either, the Article has no image. */
  defaultImage?: string | undefined;
  /** Article `author` when the instance declares none. */
  defaultAuthor: { name: string; url?: string | undefined };
}

/** Public mailing address rendered as a schema.org PostalAddress. */
export interface SeoPostalAddress {
  streetAddress: string;
  addressLocality: string;
  addressRegion: string;
  postalCode: string;
  addressCountry: string;
}

/** The site-wide Organization entity (Knowledge Graph). */
export interface SeoOrganization {
  legalName?: string | undefined;
  description: string;
  sameAs: ReadonlyArray<string>;
  /** Omitted from the Organization JSON-LD when absent; schema.org does not require it. */
  contactPoint?: { contactType: string; email: string } | undefined;
  address?: SeoPostalAddress | undefined;
}

/** The site-wide WebSite entity. */
export interface SeoWebsite {
  /**
   * Origin-relative search target carrying the `{search_term_string}` placeholder. Omit it on a
   * site without a search page; the WebSite JSON-LD then declares no SearchAction.
   */
  searchPath?: string | undefined;
}

export interface SeoConfig {
  /** Canonical origin, no trailing slash — e.g. `https://example.com`. */
  origin: string;
  site: SeoSite;
  organization: SeoOrganization;
  website?: SeoWebsite | undefined;
  jsonLd?: SeoJsonLdConfig | undefined;
  /** Shared with pagegraph({ ogImage }) so rendered tags and graph heads agree. */
  ogImage?: OgImageResolver | undefined;
  /**
   * Last-mile override for every head `seoHead` renders, e.g. to append
   * site-specific meta. Runs after the canonical, title template, and JSON-LD.
   */
  transformHead?: ((head: SeoHead) => SeoHead) | undefined;
}
