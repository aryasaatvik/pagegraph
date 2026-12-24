/**
 * `pagegraph/react` — the render layer.
 *
 * Bind the site identity once with {@link createSeo} and re-export the result
 * from one app module; route files then import `seoHead` from there and pass
 * only their own content. `Breadcrumbs` needs no identity (it reads the match
 * chain), so it stays a free export.
 *
 * Zero runtime dependencies: `react` and `@tanstack/react-router` are peers,
 * and `schema-dts` is types-only.
 */

export { createSeo } from "./create-seo";
export type { Seo, SeoHead, SeoHeadCtx } from "./create-seo";
export type {
  ArticleType,
  DeclaredHead,
  JsonLdDocument,
  SeoFaq,
  SeoImage,
  SeoPageHead,
} from "../core/declare";

export type { OgImageNode, OgImageResolver } from "../core/graph";

export type { SeoConfig, SeoOrganization, SeoPostalAddress, SeoSite, SeoWebsite } from "./site";

export type {
  ArticleParams,
  BreadcrumbItem,
  ItemListEntry,
  JsonLd,
  ServiceParams,
} from "./json-ld";

export {
  composeJsonLd,
  defineJsonLd,
  extendJsonLd,
  jsonLdGraph,
  jsonLdRef,
} from "./json-ld-composition";
export type {
  JsonLdEntityIds,
  JsonLdEntry,
  JsonLdNode,
  JsonLdTransform,
  JsonLdTransformContext,
  JsonLdTransformResult,
  SeoJsonLdConfig,
} from "./json-ld-composition";

export { Breadcrumbs, resolveCrumbTrail } from "./breadcrumbs";
export type { CrumbTrailItem } from "./breadcrumbs";

export {
  DocumentProvider,
  T,
  Title,
  Section,
  Fact,
  Visual,
  ForAgents,
  ForHumans,
  messageText,
  CaptureAnchor,
  CaptureRequest,
  createCollector,
  finishDocument,
  useCapturePage,
} from "./document";
export type { Collector, FactId } from "./document";

export {
  Plural,
  UnrenderedCopy,
  Var,
  pageLanguage,
  translator,
  useLanguage,
  useT,
} from "./language";
export type { LanguageMatch, PluralProps } from "./language";
export type { MessageValues, PluralBranches, Translate } from "../languages/format";
