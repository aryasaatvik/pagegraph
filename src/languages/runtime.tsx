/** Rebuild a page's authored React children from a translation. Loaded only by translated pages. */

import { cloneElement, createElement, Fragment, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";

import type { FactDefinition } from "../markdown/facts";
import { stableJson } from "../markdown/hash";
import { Fact, T, Title } from "../react/document";
import {
  Plural,
  pluralBranches,
  Var,
  type LanguageRuntime,
  type PluralProps,
} from "../react/language";
import { pluralText } from "./format";
import {
  mergeText,
  messageId,
  messageSource,
  parseMessage,
  templateTree,
  type MessageNode,
  type TranslationNode,
} from "./message";

const INLINE_TAGS = new Set(["em", "strong", "a", "code", "br"]);
type Props = { children?: ReactNode; href?: string; id?: string; name?: string };

/** The authored elements a translation refers to. */
interface Slots {
  readonly elements: Array<ReactElement<Props>>;
  readonly facts: Map<string, ReactElement>;
  readonly variables: Map<string, ReactElement>;
  readonly plurals: Map<string, PluralProps>;
}

interface Authored extends Slots {
  readonly tree: ReadonlyArray<MessageNode>;
}

function authored(children: ReactNode, onNumber?: () => void): Authored {
  const slots: Slots = {
    elements: [],
    facts: new Map(),
    variables: new Map(),
    plurals: new Map(),
  };
  const requireOwnName = (name: string): void => {
    if (slots.variables.has(name) || slots.plurals.has(name))
      throw new Error(`"${name}" names two values in one message; give each its own name`);
  };
  const read = (node: ReactNode): Array<MessageNode> => {
    if (node === undefined || node === null || typeof node === "boolean") return [];
    if (typeof node === "string") return [node];
    if (typeof node === "number") {
      onNumber?.();
      return [String(node)];
    }
    if (Array.isArray(node)) return node.flatMap(read);
    if (!isValidElement<Props>(node)) throw new Error("T only accepts text and inline elements");
    const { type, props } = node;
    if (type === T || type === Title || type === Fragment) return read(props.children);
    if (type === Fact) {
      const id = String(props.id);
      slots.facts.set(id, node);
      return [{ fact: id }];
    }
    if (type === Var) {
      const name = String(props.name);
      if (!/^\w+$/.test(name)) throw new Error(`Var name "${name}" must be letters or digits`);
      requireOwnName(name);
      slots.variables.set(name, node);
      return [{ variable: name }];
    }
    if (type === Plural) {
      const plural = props as unknown as PluralProps;
      requireOwnName(plural.name);
      slots.plurals.set(plural.name, plural);
      return [{ plural: plural.name, branches: pluralBranches(plural) }];
    }
    if (typeof type !== "string" || !INLINE_TAGS.has(type))
      throw new Error(
        `T only accepts text, em, strong, a, code, br, Fact, Var and Plural; found ${typeof type === "string" ? type : "a component"}`,
      );
    // Numbered before its children, as messageSource writes it.
    slots.elements.push(node);
    return [
      {
        tag: type,
        ...(typeof props.href === "string" ? { href: props.href } : {}),
        children: mergeText<MessageNode>(read(props.children)),
      },
    ];
  };
  return { tree: mergeText<MessageNode>(read(children)), ...slots };
}

const isPagePath = (href: string | undefined): href is string =>
  href !== undefined && href.startsWith("/") && !href.startsWith("//");

/** Untranslated copy, with its links still pointing at translated pages. */
function localizeLinks(children: ReactNode, path: (path: string) => string): ReactNode {
  // Spread, so authored siblings need no keys.
  if (Array.isArray(children))
    return createElement(Fragment, null, ...children.map((child) => localizeLinks(child, path)));
  if (!isValidElement<Props>(children)) return children;
  const { type, props } = children;
  if (type !== Fragment && typeof type !== "string") return children;
  const nested = props.children === undefined ? [] : [localizeLinks(props.children, path)];
  return cloneElement(
    children,
    isPagePath(props.href) ? { href: path(props.href) } : {},
    ...nested,
  );
}

const isBlank = (tree: ReadonlyArray<MessageNode>): boolean =>
  tree.every((node) => typeof node === "string" && node.trim() === "");

export interface TranslationOptions {
  readonly language: string;
  readonly draft: boolean;
  /** Translations by message key. Navigation adds the next page's. */
  readonly messages: Record<string, string>;
  /** The key a message id is stored under. */
  readonly keyLength: number;
  readonly path: (path: string) => string;
}

export function translationRuntime({
  language,
  draft,
  messages,
  keyLength,
  path,
}: TranslationOptions): LanguageRuntime {
  const keys = new Map<string, string>();
  const reported = new Set<string>();
  const lookup = (tree: ReadonlyArray<MessageNode>): string | undefined => {
    const canonical = stableJson(tree);
    let key = keys.get(canonical);
    if (key === undefined) {
      key = messageId(tree).slice(0, keyLength);
      keys.set(canonical, key);
    }
    const translation = messages[key];
    if (import.meta.env?.DEV && translation === undefined && !reported.has(key)) {
      reported.add(key);
      console.warn(`[pagegraph] ${language}: no translation for "${messageSource(tree)}"`);
    }
    return translation;
  };

  const text = (declared: string): string => {
    const translation = declared.trim() === "" ? undefined : lookup([declared]);
    // Declared text has no placeholders, so its translation is escaped text.
    return translation === undefined ? declared : parseMessage(translation).join("");
  };
  const template = (source: string): string => lookup(templateTree(source)) ?? source;

  const rebuild = (nodes: ReadonlyArray<TranslationNode>, slots: Slots): Array<ReactNode> =>
    nodes.map((node) => {
      if (typeof node === "string") return node;
      if ("fact" in node) return slots.facts.get(node.fact);
      if ("variable" in node) return slots.variables.get(node.variable);
      if ("plural" in node) {
        const plural = slots.plurals.get(node.plural);
        return plural && pluralText(language, plural.value, node.branches);
      }
      const element = slots.elements[node.element];
      if (element === undefined) throw new Error(`The page has no element ${node.element}`);
      const { href } = element.props;
      return cloneElement(
        element,
        isPagePath(href) ? { href: path(href) } : {},
        ...(node.children.length === 0 ? [] : rebuild(node.children, slots)),
      );
    });

  return {
    language,
    reading: false,
    draft,
    children(children) {
      let message: Authored;
      try {
        message = authored(children);
      } catch {
        // The build reports copy it cannot translate; the page still shows it in English.
        return children;
      }
      const translation = isBlank(message.tree) ? undefined : lookup(message.tree);
      if (translation === undefined) return localizeLinks(children, path);
      return createElement(Fragment, null, ...rebuild(parseMessage(translation), message));
    },
    template,
    text,
    fact: (definition) =>
      factText(definition, language, text, (source) => lookup(templateTree(source))),
    path,
  };
}

/** What PageGraph writes for a value, or `undefined` when only the author's wording says it. */
function generatedText(
  { kind, value, items, format }: FactDefinition,
  language: string,
  item: (text: string) => string,
  template: (source: string) => string,
): string | undefined {
  if (kind === "list" && items !== undefined)
    return new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(
      items.map(item),
    );
  if (typeof value !== "number" || format === undefined) return undefined;
  const amount = new Intl.NumberFormat(language, format.options).format(value);
  return format.per === undefined
    ? amount
    : template(`{amount} per ${format.per}`).replace("{amount}", () => amount);
}

const same = (text: string): string => text;

/** Whether the author worded this fact, so its text is a message rather than a formatted value. */
const isWorded = (definition: FactDefinition): boolean =>
  generatedText(definition, "en-US", same, same) !== definition.text;

/** A fact's value in `language`, or its English text when the wording has no translation. */
function factText(
  definition: FactDefinition,
  language: string,
  text: (text: string) => string,
  template: (source: string) => string | undefined,
): string {
  if (isWorded(definition)) return text(definition.text);
  let isMissing = false;
  const generated = generatedText(definition, language, text, (source) => {
    const translation = template(source);
    if (translation === undefined) isMissing = true;
    return translation ?? source;
  });
  return isMissing || generated === undefined ? definition.text : generated;
}

/** Renders a page in English and keeps the messages it used. */
export function readingRuntime(language: string): {
  readonly runtime: LanguageRuntime;
  readonly messages: () => Array<{ id: string; source: string }>;
  readonly problems: () => Array<string>;
} {
  const messages = new Map<string, string>();
  const problems = new Set<string>();
  const add = (tree: ReadonlyArray<MessageNode>) => {
    if (!isBlank(tree)) messages.set(messageId(tree), messageSource(tree));
  };
  const template = (source: string): string => {
    add(templateTree(source));
    return source;
  };
  const text = (declared: string): string => {
    add([declared]);
    return declared;
  };
  return {
    runtime: {
      language,
      reading: true,
      draft: false,
      children(children, source) {
        const at = source === undefined ? "" : `${source}: `;
        try {
          add(
            authored(children, () =>
              problems.add(
                `${at}a number in <T> changes the message; wrap it in <Var> or <Plural>`,
              ),
            ).tree,
          );
        } catch (cause) {
          problems.add(`${at}${cause instanceof Error ? cause.message : String(cause)}`);
        }
        return children;
      },
      template,
      text,
      fact(definition) {
        if (isWorded(definition)) text(definition.text);
        else generatedText(definition, language, text, template);
        return definition.text;
      },
      path: (path) => path,
    },
    messages: () => [...messages].map(([id, source]) => ({ id, source })),
    problems: () => [...problems],
  };
}
