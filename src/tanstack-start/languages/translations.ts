/** Read the committed language files, and list the pages they translate for the graph. */

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { SeoGraph, SeoNode } from "../../core/graph";
import type { SeoLanguages, SeoTranslation } from "../../core/languages";
import {
  decodeLocale,
  emptyLocale,
  translateText,
  type LocaleFile,
} from "../../languages/locale-file";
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

/** The title and description a page declares, before its title template. */
export const declaredText = ({ policy, instance, head }: SeoNode) => ({
  title: policy.head?.title ?? instance?.title ?? head?.title,
  description: head?.description,
});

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
      const { title, description } = declaredText(node);
      const translatedTitle = title === undefined ? undefined : translateText(locale, title);
      translations.push({
        path: joinLanguage(language, source),
        source,
        language,
        status: options.status,
        // The template keeps its place around the translated title.
        title:
          title === undefined || translatedTitle === undefined
            ? node.head?.title
            : node.head?.title?.replace(title, () => translatedTitle),
        description:
          description === undefined
            ? undefined
            : (translateText(locale, description) ?? description),
      });
    }
  }
  return { default: defaultLanguage, translations };
}
