/** Message text: `{name}` placeholders, ICU plurals and `\` escapes, filled in for one language. */

export type PluralBranches = Partial<Record<Intl.LDMLPluralRule, string>> & {
  readonly other: string;
};
export type MessageValues = Readonly<Record<string, string | number>>;

/**
 * A string in the page's language: `t("Welcome, {name}!", { name })`. Numbers are formatted.
 * A plural is `t("{count, plural, one {# icon} other {# icons}}", { count })`.
 */
export type Translate = (template: string, values?: MessageValues) => string;

/** `{name}`, `{name, plural, one {…} other {…}}`, or an escaped character. */
const PLACEHOLDER = /\\(.)|\{(\w+)(?:, plural,((?:\s*[a-z]+ \{[^{}]*\})+)\s*)?\}/g;

export function parseBranches(source: string): PluralBranches {
  const branches = Object.fromEntries(
    [...source.matchAll(/([a-z]+) \{([^{}]*)\}/g)].map(([, category, text]) => [category, text]),
  );
  if (branches["other"] === undefined)
    throw new Error(`A plural needs an "other" branch: ${source}`);
  return branches as PluralBranches;
}

/** The branch for `value`, with `#` replaced by the formatted number. */
export function pluralText(language: string, value: number, branches: PluralBranches): string {
  const branch = branches[new Intl.PluralRules(language).select(value)] ?? branches.other;
  return branch.replaceAll("#", () => new Intl.NumberFormat(language).format(value));
}

export function formatMessage(template: string, language: string, values?: MessageValues): string {
  return template.replace(
    PLACEHOLDER,
    (_match, escaped?: string, name = "", branches?: string): string => {
      if (escaped !== undefined) return escaped;
      const value = values?.[name];
      if (value === undefined) throw new Error(`No value for {${name}} in "${template}"`);
      if (branches !== undefined)
        return pluralText(language, Number(value), parseBranches(branches));
      return typeof value === "number" ? new Intl.NumberFormat(language).format(value) : value;
    },
  );
}
