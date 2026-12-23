import * as Schema from "effect/Schema";
import type * as Decision from "effect/ai/Decision";

import { globToRegExp } from "../../core/checks";
import type { PageHead } from "../../core/page-heads";
import {
  HEAD_SECTION_ID,
  hashDocument,
  type Message,
  type PageDocument,
  type SectionDocument,
} from "../../markdown/document";
import type { Facts } from "../../markdown/facts";
import { sectionMarkdown } from "../../markdown/markdown";
import type { DecisionFamily } from "../run";

const FactDefinition = Schema.Struct({
  kind: Schema.Literals(["number", "money", "list", "text"]),
  value: Schema.Json,
  text: Schema.String,
  items: Schema.optionalKey(Schema.Array(Schema.String)),
});

/** Authored prose, code-owned facts, and evidence supplied to adopter rules. */
export const claimsInput = Schema.Struct({
  path: Schema.String,
  evidence: Schema.optionalKey(Schema.String),
  section: Schema.Struct({
    id: Schema.String,
    kind: Schema.String,
    markdown: Schema.String,
    messages: Schema.Array(
      Schema.Struct({
        hash: Schema.String,
        text: Schema.String,
        facts: Schema.Array(Schema.String),
      }),
    ),
  }),
  facts: Schema.Record(Schema.String, FactDefinition),
  context: Schema.optionalKey(Schema.String),
});
export type ClaimsInput = typeof claimsInput.Type;
export type ClaimsRules = Decision.Definition<
  typeof claimsInput,
  Record<string, Decision.Probability>
>;
/**
 * What a rule reads besides the section, its page's evidence and the facts the section renders.
 * An omitted list means everything, so a rule is narrowed only where its author says so.
 */
export interface ClaimsScope {
  /**
   * Globs over fact ids the rule compares copy with, such as `["*Price"]`. The model cannot catch
   * copy that contradicts a fact left out here unless the section renders that fact.
   */
  readonly facts?: ReadonlyArray<string>;
  /** Names of `context` entries the rule needs. `[]` leaves all context out. */
  readonly context?: ReadonlyArray<string>;
}
export interface ClaimsOptions {
  readonly rules: ClaimsRules;
  readonly model: string;
  readonly cutoff?: number;
  /** Policy text for every rule, or named texts that `scopes` can select from. */
  readonly context?: string | Readonly<Record<string, string>>;
  /** Scopes by rule name. Rules with the same scope are asked together, in one call per section. */
  readonly scopes?: Readonly<Record<string, ClaimsScope>>;
  /**
   * Names the environment whose answers a check records. Defaults to the Vite command and mode,
   * such as `build-production`. Set it when something else changes your copy, facts or rules.
   */
  readonly environment?: string | undefined;
  /** Exclude metadata by path glob; captured sections remain in the gate. */
  readonly excludeHeads?: ReadonlyArray<string>;
}
export type ClaimsVerdict = "pass" | "violation";

/** Claims use a single upper cutoff; probabilities below it pass without a review band. */
export function claimsFamily(
  rules: ClaimsRules,
): DecisionFamily<ClaimsInput, ClaimsRules["decisions"]> {
  if (Object.keys(rules.decisions).length === 0)
    throw new Error("Claims need at least one decision rule");
  if (Object.values(rules.decisions).some((rule) => rule._tag !== "Probability"))
    throw new Error("Claims rules must be probability decisions");
  return {
    name: "claims",
    input: claimsInput,
    definitionFor: () => rules,
    inputRef: (input) => `${input.path} › ${input.section.id}`,
    evaluate: (_input, answers, cutoff): ClaimsVerdict =>
      Object.values(answers).some((answer) => answer.probability >= cutoff) ? "violation" : "pass",
  };
}

/** Heads describe only pages outside capture; duplicate ownership fails before evaluation. */
export function resolveClaimsDocuments(
  documents: ReadonlyArray<PageDocument>,
  heads: ReadonlyArray<PageHead>,
  excludeHeads: ReadonlyArray<string> = [],
): ReadonlyArray<PageDocument> {
  const paths = new Set<string>();
  for (const document of documents) {
    if (paths.has(document.path)) throw new Error(`Duplicate claims page path "${document.path}"`);
    paths.add(document.path);
  }
  const seenHeads = new Set<string>();
  const excludes = excludeHeads.map(globToRegExp);
  const extra: Array<PageDocument> = [];
  for (const head of heads) {
    if (seenHeads.has(head.path)) throw new Error(`Duplicate claims head path "${head.path}"`);
    seenHeads.add(head.path);
    if (paths.has(head.path)) throw new Error(`Duplicate claims page path "${head.path}"`);
    if (excludes.some((pattern) => pattern.test(head.path))) continue;
    const document = { ...head, sections: [], messages: [], facts: [] };
    extra.push({ ...document, hash: hashDocument(document) });
  }
  return [...documents, ...extra];
}
function sectionMessages(section: SectionDocument): ReadonlyArray<Message> {
  return [
    ...(section.title === undefined ? [] : [section.title]),
    ...section.body.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
    ...section.items.flatMap((item) => [
      ...(item.title === undefined ? [] : [item.title]),
      ...item.body.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
      ...item.cells,
    ]),
  ];
}

/** Selected texts in the order `context` declares them. */
function contextText(
  context: ClaimsOptions["context"],
  names?: ReadonlyArray<string>,
): string | undefined {
  if (context === undefined || names?.length === 0) return undefined;
  if (typeof context === "string") return context;
  const texts = Object.entries(context).flatMap(([name, text]) =>
    names === undefined || names.includes(name) ? [text] : [],
  );
  return texts.length === 0 ? undefined : texts.join("\n\n");
}

/**
 * Every section with every fact and all context: what a rule without a scope is asked.
 * Source locations do not enter model input or answer identity.
 */
export function claimsInputs(
  documents: ReadonlyArray<PageDocument>,
  heads: ReadonlyArray<PageHead>,
  facts: Facts,
  options: Pick<ClaimsOptions, "context" | "excludeHeads"> = {},
): ReadonlyArray<ClaimsInput> {
  const excludes = (options.excludeHeads ?? []).map(globToRegExp);
  const context = contextText(options.context);
  return resolveClaimsDocuments(documents, heads, options.excludeHeads).flatMap((document) => {
    const sections: ReadonlyArray<SectionDocument> = [
      ...document.sections,
      ...(excludes.some((pattern) => pattern.test(document.path))
        ? []
        : [
            {
              id: HEAD_SECTION_ID,
              kind: "head",
              claimsMarkdown: `${document.title}\n\n${document.description}`,
              body: [],
              items: [],
              source: document.path,
              audience: "all" as const,
            },
          ]),
    ];
    return sections.map((section) => {
      const evidence = document.sections
        .filter((entry) => entry.evidence === true && entry !== section)
        .map((entry) => entry.claimsMarkdown ?? sectionMarkdown(entry, { includeHumans: true }))
        .join("\n\n");
      return Schema.decodeUnknownSync(claimsInput)({
        path: document.path,
        ...(evidence === "" ? {} : { evidence }),
        section: {
          id: section.id,
          kind: section.kind,
          markdown: section.claimsMarkdown ?? sectionMarkdown(section, { includeHumans: true }),
          messages: sectionMessages(section).map(({ hash, text, facts }) => ({
            hash,
            text,
            facts,
          })),
        },
        facts,
        ...(context === undefined ? {} : { context }),
      });
    });
  });
}

/** Rules that share a scope, and what they are asked about each section. */
export interface ClaimsQuestions {
  readonly rules: ClaimsRules;
  readonly inputs: ReadonlyArray<ClaimsInput>;
}

/** A misspelled scope would silently hide a fact or policy from its rule, so it fails. */
function checkScopes(facts: Facts, options: ClaimsOptions): void {
  const { context, rules, scopes = {} } = options;
  const contextNames = typeof context === "object" ? Object.keys(context) : [];
  const factIds = Object.keys(facts);
  for (const [rule, scope] of Object.entries(scopes)) {
    if (!Object.hasOwn(rules.decisions, rule))
      throw new Error(`Claims scope "${rule}" does not name a rule`);
    for (const pattern of scope.facts ?? []) {
      const matcher = globToRegExp(pattern);
      if (!factIds.some((id) => matcher.test(id)))
        throw new Error(`Claims scope "${rule}" selects facts "${pattern}", which match no fact`);
    }
    for (const name of scope.context ?? [])
      if (!contextNames.includes(name))
        throw new Error(
          `Claims scope "${rule}" selects context "${name}", which claims.context does not name`,
        );
  }
}

/**
 * Group rules by scope and give each group only the facts and context it declares. `inputs` are
 * the unscoped {@link claimsInputs}, which rules without a scope keep unchanged.
 */
export function claimsQuestions(
  inputs: ReadonlyArray<ClaimsInput>,
  facts: Facts,
  options: ClaimsOptions,
): ReadonlyArray<ClaimsQuestions> {
  checkScopes(facts, options);
  const groups = new Map<string, { scope: ClaimsScope; names: Array<string> }>();
  for (const name of Object.keys(options.rules.decisions)) {
    const declared = options.scopes?.[name];
    const scope: ClaimsScope = {
      ...(declared?.facts === undefined ? {} : { facts: [...new Set(declared.facts)].sort() }),
      ...(declared?.context === undefined
        ? {}
        : { context: [...new Set(declared.context)].sort() }),
    };
    const key = JSON.stringify(scope);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { scope, names: [name] });
    else group.names.push(name);
  }
  if (groups.size === 0) return [{ rules: options.rules, inputs }];
  return [...groups.values()].map(({ scope, names }) => ({
    rules: {
      ...options.rules,
      decisions: Object.fromEntries(names.map((name) => [name, options.rules.decisions[name]!])),
    },
    inputs:
      scope.facts === undefined && scope.context === undefined
        ? inputs
        : inputs.map((input) => scopedInput(input, scope, options.context)),
  }));
}

function scopedInput(
  { context: _context, facts, ...input }: ClaimsInput,
  scope: ClaimsScope,
  context: ClaimsOptions["context"],
): ClaimsInput {
  const patterns = scope.facts?.map(globToRegExp);
  const rendered = new Set(input.section.messages.flatMap((message) => message.facts));
  const selected = contextText(context, scope.context);
  return {
    ...input,
    // Sorted, so moving a fact within its module does not ask the question again.
    facts: Object.fromEntries(
      Object.entries(facts)
        .filter(
          ([id]) =>
            patterns === undefined ||
            rendered.has(id) ||
            patterns.some((pattern) => pattern.test(id)),
        )
        .sort(([left], [right]) => (left < right ? -1 : 1)),
    ),
    ...(selected === undefined ? {} : { context: selected }),
  };
}
