import { globToRegExp } from "../../core/checks";
import type { SeoGraph } from "../../core/graph";

export interface LanguageOptions {
  /**
   * A `"draft"` page is `noindex`, stays out of the sitemap, alternates and `llms.txt`, and shows
   * English where a translation is missing. A `"live"` page is published like any other, and the
   * build fails while it has a missing, outdated, invalid or unreviewed translation.
   */
  readonly status: "draft" | "live";
  /** Graph paths to serve in this language: exact paths or globs such as `/tools/*`. */
  readonly pages: ReadonlyArray<string>;
  /** Guidance for `pagegraph translate`. A site never ships it. */
  readonly translate?: TranslateOptions | undefined;
}

export interface TranslateOptions {
  /** OpenRouter model id. Defaults to `anthropic/claude-sonnet-5.6`. */
  readonly model?: string | undefined;
  /** How to write, such as `"Address the reader as tú."`. */
  readonly style?: string | undefined;
  /** Fixed translations of terms. Map a name to itself to keep it in English. */
  readonly glossary?: Readonly<Record<string, string>> | undefined;
}

/** The default language, plus options for each translated one: `{ default: "en", es: { … } }`. */
export interface LanguagesOptions {
  /** The language pages are written in. It keeps its URLs. */
  readonly default: string;
  readonly [language: string]: string | LanguageOptions;
}

export interface Languages {
  readonly defaultLanguage: string;
  readonly translated: ReadonlyMap<string, LanguageOptions>;
}

const requireTag = (language: string): void => {
  let canonical: string | undefined;
  try {
    [canonical] = Intl.getCanonicalLocales(language);
  } catch {
    // Reported below.
  }
  if (canonical !== language)
    throw new Error(
      `pagegraph({ languages }): "${language}" is not a language tag${canonical === undefined ? "" : `; write "${canonical}"`}.`,
    );
};

export function resolveLanguages(options: LanguagesOptions | undefined): Languages | undefined {
  if (options === undefined) return undefined;
  const { default: defaultLanguage, ...rest } = options;
  requireTag(defaultLanguage);
  const translated = new Map<string, LanguageOptions>();
  for (const [language, value] of Object.entries(rest)) {
    requireTag(language);
    const at = `pagegraph({ languages }): "${language}"`;
    if (language === defaultLanguage) throw new Error(`${at} is already the default language.`);
    if (typeof value === "string" || !Array.isArray(value.pages))
      throw new Error(`${at} needs { status: "draft" | "live", pages: [...] }.`);
    if (value.status !== "draft" && value.status !== "live")
      throw new Error(`${at} has status "${String(value.status)}"; use "draft" or "live".`);
    const { model, style, glossary = {} } = value.translate ?? {};
    if (
      [model, style].some((text) => text !== undefined && typeof text !== "string") ||
      !Object.values(glossary).every((term) => typeof term === "string")
    )
      throw new Error(
        `${at} has an invalid translate option; it takes { model, style, glossary: { term: "translation" } }.`,
      );
    translated.set(language, value);
  }
  if (translated.size === 0)
    throw new Error("pagegraph({ languages }) needs a language besides the default.");
  return { defaultLanguage, translated };
}

/** The concrete graph pages a language serves. A pattern that matches none is a mistake. */
export function languagePages(
  graph: SeoGraph,
  language: string,
  { pages }: LanguageOptions,
): Array<string> {
  const paths = [...graph.nodes.values()]
    .filter((node) => !node.path.includes("$") && node.policy.redirectTo === undefined)
    .map((node) => node.path);
  const matched = new Set<string>();
  for (const pattern of pages) {
    const matches = paths.filter((path) => globToRegExp(pattern).test(path));
    if (matches.length === 0)
      throw new Error(
        `pagegraph({ languages }): "${pattern}" in "${language}" matches no page. Pages come from routes with staticData.seo and from collections.`,
      );
    for (const path of matches) matched.add(path);
  }
  return [...matched].sort();
}
