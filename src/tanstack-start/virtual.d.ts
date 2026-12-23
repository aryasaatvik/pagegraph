declare module "virtual:pagegraph/runtime" {
  import type { SeoGraphJson } from "../core/wire";
  import type { Facts } from "../markdown/facts";
  import type { SiteRuntime } from "./graph";

  /** `null` inside the `pagegraph` environment, where the graph is being built. */
  export const graph: SeoGraphJson | null;
  export const site: SiteRuntime | null;
  export const markdown: { readonly origin: string } | null;
  export const facts: Facts | undefined;
}

declare module "virtual:pagegraph/prerender-server" {
  const server: { fetch(request: Request): Response | Promise<Response> };
  export default server;
}

declare module "virtual:pagegraph/languages" {
  import type { LanguagePages } from "../languages/router";

  export const defaultLanguage: string;
  /** The translated languages; empty without `pagegraph({ languages })`. */
  export const languages: Readonly<Record<string, LanguagePages>>;
  /** The translated languages that must stay out of search. */
  export const drafts: ReadonlyArray<string>;
  /** Every indexable version of a page: its languages and their Open Graph locales, by page. */
  export const alternates: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Public paths of the live pages' Markdown twins. */
  export const twins: ReadonlyArray<string>;
}

declare module "virtual:pagegraph/browser-languages" {
  import type { LanguagePages } from "../languages/router";

  export const languages: Readonly<
    Record<string, () => Promise<{ readonly default: LanguagePages }>>
  >;
}
