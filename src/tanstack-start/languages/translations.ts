/** Read the committed language files, and list the pages they translate for the graph. */

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { applyTitleTemplate } from "../../core/declare";
import type { SeoGraph, SeoNode } from "../../core/graph";
import type { SeoLanguages, SeoTranslation } from "../../core/languages";
import {
  decodeLocale,
  emptyLocale,
  translateTemplate,
  translateText,
  type LocaleFile,
} from "../../languages/locale-file";
import { formatMessage } from "../../languages/format";
import { joinLanguage } from "../../languages/paths";
import { languagePages, type Languages } from "./config";

export const LOCALES_DIRECTORY = "pagegraph/locales";
export const localePath = (language: string): string => `${LOCALES_DIRECTORY}/${language}.json`;

export async function readLocale(root: string, language: string): Promise<LocaleFile> {
  const path = localePath(language);
  const json = await readFile(resolve(root, path), "utf8").catch((cause: unknown) => {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (json === undefined) return emptyLocale;
  try {
    return decodeLocale(json);
  } catch (cause) {
    throw new Error(`${path}: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

/** The title and description a page declares as plain text, before its title template. */
export const declaredText = ({ policy, instance, head }: SeoNode) => ({
  title: typeof policy.head === "function" ? undefined : (policy.head?.title ?? instance?.title),
  description: head?.description,
});

/** The same, in `language`, or in English until translated. */
function translatedText(node: SeoNode, locale: LocaleFile, language: string) {
  const { head } = node.policy;
  if (typeof head === "function")
    return head((template, values) =>
      formatMessage(translateTemplate(locale, template), language, values),
    );
  const { title, description } = declaredText(node);
  const text = (declared: string | undefined) =>
    declared === undefined ? undefined : (translateText(locale, declared) ?? declared);
  return { title: text(title), description: text(description) };
}

/** Every translated page, with its listing text in that language or in English until translated. */
export async function graphLanguages(
  graph: SeoGraph,
  { defaultLanguage, translated }: Languages,
  root: string,
): Promise<SeoLanguages> {
  const translations: Array<SeoTranslation> = [];
  for (const [language, options] of translated) {
    const locale = await readLocale(root, language);
    for (const source of languagePages(graph, language, options)) {
      const node = graph.nodes.get(source);
      if (node === undefined) continue;
      const { title, description } = translatedText(node, locale, language);
      translations.push({
        path: joinLanguage(language, source),
        source,
        language,
        status: options.status,
        // As `seo.head` renders it: the template around the translated title.
        title:
          title === undefined ? undefined : applyTitleTemplate(node.policy.titleTemplate, title),
        ...(node.policy.titleTemplate === undefined ? {} : { pageTitle: title }),
        description,
      });
    }
  }
  return { default: defaultLanguage, translations };
}
