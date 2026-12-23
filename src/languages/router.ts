/**
 * Bind one router to one translated language. Loaded by the server, and by the browser only on a
 * translated page. The language never changes for a router's lifetime: a link that leaves it loads
 * a new document.
 */

import type { AnyRoute, AnyRouter, LocationRewrite } from "@tanstack/react-router";

import { matchLanguage, type LanguageMatch, type LanguageRuntime } from "../react/language";
import { MESSAGE_KEY_LENGTH } from "./key";
import { joinLanguage, pagePath, routerBase, splitLanguage } from "./paths";
import { translationRuntime } from "./runtime";

/** What the server sends a translated page. English pages send nothing. */
export interface LanguagePacket {
  readonly language: string;
  readonly messages: Record<string, string>;
}

/** A translated language's pages, each with a loader for its translations. */
export type LanguagePages = Readonly<
  Record<string, () => Promise<{ readonly default: Readonly<Record<string, string>> }>>
>;

interface RouterLanguage extends LanguageRuntime {
  /** Add a page's translations before its head and components render. */
  readonly load?: (path: string) => Promise<void>;
}

const routerLanguage = (match: LanguageMatch) => matchLanguage(match) as RouterLanguage | undefined;

const boundRoots = new WeakSet<object>();

/**
 * Every navigation, preload and server request loads its page's translations first, and every
 * translated page is a draft. The route tree is shared by requests, so both read the language from
 * the router's own context.
 */
function bindRoot({ options }: AnyRoute): void {
  if (boundRoots.has(options)) return;
  boundRoots.add(options);
  const { beforeLoad, head } = options;
  options.beforeLoad = async (
    load: LanguageMatch & { readonly location: { readonly pathname: string } },
  ) => {
    await routerLanguage(load)?.load?.(load.location.pathname);
    return beforeLoad?.(load);
  };
  options.head = async (page) => {
    const declared = (await head?.(page)) ?? {};
    if (routerLanguage(page.match)?.load === undefined) return declared;
    return {
      ...declared,
      meta: [...(declared.meta ?? []), { name: "robots", content: "noindex" }],
    };
  };
}

export function setRuntime(router: AnyRouter, pagegraph: LanguageRuntime): void {
  router.options.context = { ...router.options.context, pagegraph };
}

export function bindLanguage(
  router: AnyRouter,
  { language, messages }: LanguagePacket,
  pages: LanguagePages,
): void {
  const isTranslated = (pathname: string): boolean => Object.hasOwn(pages, pagePath(pathname));
  const publicPath = (href: string): string => {
    const [path = ""] = href.split(/[?#]/, 1);
    // Plain anchors write the router's base themselves.
    const base = path.startsWith(`${routerBase()}/`) ? routerBase() : "";
    const pathname = path.slice(base.length);
    return isTranslated(pathname)
      ? base + joinLanguage(language, pathname) + href.slice(path.length)
      : href;
  };
  const runtime: RouterLanguage = {
    ...translationRuntime({ language, messages, keyLength: MESSAGE_KEY_LENGTH, path: publicPath }),
    async load(path) {
      const page = pages[pagePath(path)];
      // Ids are hashes of the English, so pages can share one dictionary.
      if (page !== undefined) Object.assign(messages, (await page()).default);
    },
  };

  const app = router.options.rewrite;
  const at = (url: URL, pathname: string): URL => {
    // Router reads the internal href from the URL it passed, so that one must not change.
    const next = new URL(url);
    next.pathname = pathname;
    return next;
  };
  const rewrite: LocationRewrite = {
    input: ({ url }) => {
      const own = splitLanguage(url.pathname, { [language]: true });
      const internal = own === undefined ? url : at(url, own.pathname);
      return app?.input?.({ url: internal }) ?? internal;
    },
    output: ({ url }) => {
      const written = app?.output?.({ url }) ?? url;
      const target = typeof written === "string" ? new URL(written) : written;
      return isTranslated(url.pathname)
        ? at(target, joinLanguage(language, target.pathname))
        : target;
    },
  };

  setRuntime(router, runtime);
  router.update({ ...router.options, rewrite });
  bindRoot(router.options.routeTree);

  // Router follows an external location with a document load, which starts the other language.
  const buildLocation = router.buildLocation;
  router.buildLocation = ((options) => {
    const location = buildLocation(options);
    const target = location.maskedLocation ?? location;
    if (!isTranslated(target.pathname)) target.external = true;
    return location;
  }) as typeof buildLocation;
}
