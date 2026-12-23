/** Hold a site's rendered languages to the graph: each published version names all the others. */

import type { Violation } from "./checks";
import { checkPageContent, extractPageContent, type RenderedDocument } from "./content";
import type { SeoGraph } from "./graph";
import { decodeEntities } from "./html-entities";
import { documentLanguage, languageAlternates } from "./inspect-html";
import { pageVersions, type PageVersion, type SeoTranslation } from "./languages";
import { urlPath } from "./links";
import { hasNoindex, isSitemapEligible } from "./projections";

const structural = (rule: string, path: string, message: string, fix: string): Violation => ({
  rule,
  severity: "structural",
  path,
  message,
  fix,
});

const draftPaths = (graph: SeoGraph): ReadonlySet<string | undefined> =>
  new Set(
    (graph.languages?.translations ?? [])
      .filter(({ status }) => status === "draft")
      .map(({ path }) => urlPath(path)),
  );

const isLanguage = (lang: string | undefined, language: string): boolean => {
  const [actual, expected] = [lang?.toLowerCase(), language.toLowerCase()];
  return actual === expected || actual?.startsWith(`${expected}-`) === true;
};

/** The rules every page follows, for a page the graph holds as a translation. */
function checkTranslation(
  graph: SeoGraph,
  { path, source, language, status }: SeoTranslation,
  document: RenderedDocument,
): ReadonlyArray<Violation> {
  if (!document.ok || urlPath(document.finalPath) !== urlPath(path))
    return [
      structural(
        "rendered-page-unavailable",
        path,
        document.ok
          ? `Rendered page redirects to "${document.finalPath}".`
          : `Could not read the rendered page: ${document.error}.`,
        "Wrap the server handler in withLanguages and the router in localizeRouter.",
      ),
    ];
  const node = graph.nodes.get(source);
  const content = extractPageContent(document.html);
  const isIndexable = status === "live" && node !== undefined && isSitemapEligible(node);
  const violations: Array<Violation> = [];
  if (isIndexable === hasNoindex(content.robots))
    violations.push(
      structural(
        "rendered-robots-mismatch",
        path,
        isIndexable
          ? `Page is in the sitemap but renders robots "${content.robots}".`
          : `${status === "draft" ? "A draft" : `"${source}" is noindex and its translation`} must render noindex, but the page has ${content.robots ? `robots "${content.robots}"` : "no robots meta"}.`,
        "Render the head with seo.head or seo.seoHead, and return localizeRouter(router) from getRouter.",
      ),
    );
  if (!isIndexable) return violations;

  const canonical = content.canonical === undefined ? undefined : urlPath(content.canonical);
  if (canonical !== urlPath(path)) {
    const other = pageVersions(graph, source).find(
      (version) => urlPath(version.path) === canonical,
    );
    violations.push(
      structural(
        "rendered-canonical-mismatch",
        path,
        content.canonical === undefined
          ? "Rendered page has no canonical link."
          : other === undefined
            ? `Rendered canonical "${content.canonical}" does not point at "${path}".`
            : `Rendered canonical "${content.canonical}" is the "${other.language}" version, which keeps the "${language}" one out of search.`,
        "Render a self-referencing canonical in every language.",
      ),
    );
  }
  for (const finding of checkPageContent(content)) violations.push({ ...finding, path });
  return violations;
}

/** Check one page's links to its other versions against what the graph publishes. */
function checkAlternates(
  path: string,
  versions: ReadonlyArray<PageVersion>,
  linked: ReadonlyMap<string, string | undefined>,
  linkedFrom: ReadonlyArray<string>,
): ReadonlyArray<Violation> {
  const [original] = versions;
  const expected = [
    ...versions,
    ...(original === undefined ? [] : [{ language: "x-default", path: original.path }]),
  ];
  const absent = expected.filter(
    (version) => linked.get(version.language) !== urlPath(version.path),
  );
  const linkedPaths = new Set(linked.values());
  const unanswered = linkedFrom.filter(
    (other) =>
      !linkedPaths.has(urlPath(other)) && !versions.some((version) => version.path === other),
  );
  const missing = [
    ...absent.map((version) => `${version.language} "${version.path}"`),
    ...unanswered.map((other) => `"${other}", which links here`),
  ];
  return missing.length === 0
    ? []
    : [
        structural(
          "one-sided-alternate",
          path,
          `The head has no hreflang link to ${missing.join(", ")}. Search engines ignore alternates that do not link back.`,
          "Render the head with seo.head or seo.seoHead in every language.",
        ),
      ];
}

/** Judge rendered pages of a site with more than one language. Empty for any other site. */
export function checkRenderedLanguages(
  graph: SeoGraph,
  documents: ReadonlyArray<RenderedDocument>,
): ReadonlyArray<Violation> {
  const { languages } = graph;
  if (languages === undefined) return [];
  const translations = new Map(languages.translations.map((page) => [page.path, page]));
  const drafts = draftPaths(graph);
  const violations: Array<Violation> = [];
  const pages = documents.flatMap((document) => {
    if (!document.ok || urlPath(document.finalPath) !== urlPath(document.path)) return [];
    const alternates = languageAlternates(document.html);
    return [
      {
        path: document.path,
        html: document.html,
        linked: new Map(alternates.map(({ language, href }) => [language, urlPath(href)])),
      },
    ];
  });

  const linkedFrom = new Map<string | undefined, Array<string>>();
  for (const { path, linked } of pages)
    for (const target of new Set(linked.values())) {
      if (target === urlPath(path)) continue;
      const sources = linkedFrom.get(target);
      if (sources) sources.push(path);
      else linkedFrom.set(target, [path]);
    }

  for (const document of documents) {
    const translation = translations.get(document.path);
    if (translation !== undefined)
      violations.push(...checkTranslation(graph, translation, document));
  }
  for (const { path, html, linked } of pages) {
    const translation = translations.get(path);
    const language = translation?.language ?? languages.default;
    const versions = pageVersions(graph, translation?.source ?? path);
    const lang = documentLanguage(html);
    if ((translation !== undefined || versions.length > 0) && !isLanguage(lang, language))
      violations.push(
        structural(
          "rendered-language-mismatch",
          path,
          `The page is in "${language}" but renders ${lang === undefined ? "no <html lang>" : `<html lang="${lang}">`}.`,
          "Set <html lang={useLanguage()}> in the root route.",
        ),
      );
    if (translation?.status === "draft") {
      if (linked.size > 0)
        violations.push(
          structural(
            "draft-in-alternates",
            path,
            "A draft links to other languages, which offers it to search engines.",
            "Remove the hreflang links until the language is live.",
          ),
        );
      continue;
    }
    for (const [name, target] of linked)
      if (drafts.has(target))
        violations.push(
          structural(
            "draft-in-alternates",
            path,
            `The "${name}" hreflang link points at the draft "${target}".`,
            "Remove the link until the language is live.",
          ),
        );
    violations.push(
      ...checkAlternates(path, versions, linked, linkedFrom.get(urlPath(path)) ?? []),
    );
  }
  return violations;
}

/** Drafts a served sitemap lists, as a page or as another page's alternate. */
export function checkSitemapDrafts(graph: SeoGraph, sitemap: string): ReadonlyArray<Violation> {
  const drafts = draftPaths(graph);
  const listed = [...sitemap.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>|\bhref=["']([^"']*)["']/g)].map(
    ([, loc, href]) => urlPath(decodeEntities(loc ?? href ?? "")),
  );
  return [...new Set(listed)].flatMap((path) =>
    path === undefined || !drafts.has(path)
      ? []
      : [
          structural(
            "draft-in-sitemap",
            path,
            `The served sitemap lists the draft "${path}".`,
            "Serve sitemapXml from pagegraph/tanstack-start/server, or remove the URL until the language is live.",
          ),
        ],
  );
}
