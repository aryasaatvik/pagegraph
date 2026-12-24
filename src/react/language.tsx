/**
 * Copy in the page's language. English needs none of the translation code: components render their
 * children, and strings fill their own placeholders. A translated page, or the pass that reads a
 * page's English copy, puts a {@link LanguageRuntime} in its own router's context.
 *
 * `import.meta.env.PAGEGRAPH_LANGUAGE` is the default language when `pagegraph({ languages })` is
 * set. Vite replaces it, so a single-language build drops every branch that reads it.
 */

import { useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";

import {
  formatMessage,
  pluralText,
  type PluralBranches,
  type Translate,
} from "../languages/format";
import type { FactDefinition } from "../markdown/facts";

export interface LanguageRuntime {
  readonly language: string;
  /** Reading English copy for translation: render copy the default view leaves out. */
  readonly reading: boolean;
  /** A translated page that must stay out of search. */
  readonly draft: boolean;
  /** Children of a `<T>` or `<Title>`. */
  readonly children: (children: ReactNode, source: string | undefined) => ReactNode;
  /** A `t("…")` template, before its values are filled in. */
  readonly template: (template: string) => string;
  /** Plain declared text, such as a static title. */
  readonly text: (text: string) => string;
  readonly fact: (definition: FactDefinition) => string;
  /** The public path of a page in this language. */
  readonly path: (path: string) => string;
}

interface LanguageContext {
  readonly pagegraph?: LanguageRuntime | undefined;
}

/** A route match, or anything carrying its context. */
export interface LanguageMatch {
  readonly context?: unknown;
}

export const matchLanguage = (match: LanguageMatch): LanguageRuntime | undefined =>
  (match.context as LanguageContext | undefined)?.pagegraph;

export function useLanguageRuntime(): LanguageRuntime | undefined {
  const router = useRouter({ warn: false });
  return (router?.options.context as LanguageContext | undefined)?.pagegraph;
}

export const defaultLanguage = (): string => import.meta.env?.PAGEGRAPH_LANGUAGE || "en";

/** The page's language, for `<html lang>` and `Intl` formatters. */
export function useLanguage(): string {
  return useLanguageRuntime()?.language ?? defaultLanguage();
}

const bind =
  (runtime: LanguageRuntime | undefined): Translate =>
  (template, values) =>
    formatMessage(
      runtime?.template(template) ?? template,
      runtime?.language ?? defaultLanguage(),
      values,
    );

/** Translate alt text, labels and other strings while rendering. */
export function useT(): Translate {
  return bind(useLanguageRuntime());
}

/** The page's language in a route's `head`, for `Intl` formatters. Use `useLanguage` to render. */
export function pageLanguage(match: LanguageMatch): string {
  return matchLanguage(match)?.language ?? defaultLanguage();
}

/** Translate a dynamic `head`: `head: ({ match }) => ({ meta: [{ title: translator(match)("…") }] })`. */
export function translator(match: LanguageMatch): Translate {
  return bind(matchLanguage(match));
}

/**
 * Strings the page shows only after an interaction, such as an open menu or an error, exactly as
 * `t()` receives them. The build translates what a page renders, so it needs that copy listed.
 * Renders nothing, and stays out of the page's Markdown.
 */
export function UnrenderedCopy({ messages }: { messages: ReadonlyArray<string> }) {
  if (import.meta.env?.PAGEGRAPH_LANGUAGE) {
    const runtime = useLanguageRuntime();
    if (runtime?.reading) for (const message of messages) runtime.template(message);
  }
  return null;
}

/** A runtime value inside `<T>`. Translations keep it and may move it. */
export function Var({ children }: { name: string; children?: ReactNode }) {
  return <>{children}</>;
}

export type PluralProps = PluralBranches & { name: string; value: number };

export const pluralBranches = ({
  name: _name,
  value: _value,
  ...branches
}: PluralProps): PluralBranches => branches;

/** Words that depend on a number: `<Plural name="icons" value={n} one="# icon" other="# icons" />`. */
export function Plural(props: PluralProps) {
  return <>{pluralText(useLanguage(), props.value, pluralBranches(props))}</>;
}
