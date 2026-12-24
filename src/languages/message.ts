/**
 * A message's authored tree, its identity, and the text a translator sees.
 *
 * `<T>Read <a href="/terms">our <em>terms</em></a>, <Var name="name">{name}</Var>.</T>` reads as
 * `Read <0>our <1>terms</1></0>, {name}.` Elements are numbered in document order. A translation
 * keeps every placeholder and its nesting and may reorder siblings.
 */

import { contentHash } from "../markdown/hash";
import { parseBranches, type PluralBranches } from "./format";

export type MessageNode =
  | string
  | { readonly fact: string }
  | { readonly variable: string }
  | { readonly plural: string; readonly branches: PluralBranches }
  | {
      readonly tag: string;
      readonly href?: string;
      readonly children: ReadonlyArray<MessageNode>;
    };

/** A parsed translation. Elements are referred to by number; their tag and link stay in the page. */
export type TranslationNode =
  | Exclude<MessageNode, { readonly tag: string }>
  | { readonly element: number; readonly children: ReadonlyArray<TranslationNode> };

/** Bump when the canonical tree changes shape: every stored id changes with it. */
const IDENTITY_VERSION = 1;

/** Adjacent text is one node however the JSX or a template literal split it. */
export function mergeText<Node>(nodes: ReadonlyArray<Node | string>): Array<Node | string> {
  const merged: Array<Node | string> = [];
  for (const node of nodes) {
    const last = merged.at(-1);
    if (typeof node === "string" && typeof last === "string")
      merged[merged.length - 1] = last + node;
    else if (node !== "") merged.push(node);
  }
  return merged;
}

/** Runtime values, source locations and translated URLs are not part of a message's identity. */
export const messageId = (tree: ReadonlyArray<MessageNode>): string =>
  contentHash([IDENTITY_VERSION, tree]);

export const escapeText = (text: string): string => text.replace(/[\\{}]|<(?=\/?\d)/g, "\\$&");

const branchesText = (branches: PluralBranches): string =>
  Object.entries(branches)
    .map(([category, text]) => `${category} {${text}}`)
    .join(" ");

/** The English a translator reads and the language file stores. */
export function messageSource(tree: ReadonlyArray<MessageNode>): string {
  let element = 0;
  const write = (nodes: ReadonlyArray<MessageNode>): string =>
    nodes
      .map((node) => {
        if (typeof node === "string") return escapeText(node);
        if ("fact" in node) return `{fact:${node.fact}}`;
        if ("variable" in node) return `{${node.variable}}`;
        if ("plural" in node) return `{${node.plural}, plural, ${branchesText(node.branches)}}`;
        const index = element++;
        return node.children.length === 0
          ? `<${index}/>`
          : `<${index}>${write(node.children)}</${index}>`;
      })
      .join("");
  return write(tree);
}

const TOKEN =
  /\\(.)|<(\d+)\/>|<(\d+)>|<\/(\d+)>|\{fact:([^{}]+)\}|\{(\w+)\}|\{(\w+), plural,((?:\s*[a-z]+ \{[^{}]*\})+)\s*\}|([{}])/g;

/** Parse stored or authored message text. Throws on unbalanced elements and stray braces. */
export function parseMessage(text: string): Array<TranslationNode> {
  const root: Array<TranslationNode> = [];
  const open: Array<{ element: number; children: Array<TranslationNode> }> = [];
  let position = 0;
  const push = (node: TranslationNode) => (open.at(-1)?.children ?? root).push(node);
  for (const match of text.matchAll(TOKEN)) {
    const [token, escaped, empty, start, end, fact, variable, plural, branches, stray] = match;
    if (match.index > position) push(text.slice(position, match.index));
    position = match.index + token.length;
    if (escaped !== undefined) push(escaped);
    else if (empty !== undefined) push({ element: Number(empty), children: [] });
    else if (start !== undefined) {
      const node = { element: Number(start), children: [] };
      push(node);
      open.push(node);
    } else if (end !== undefined) {
      const node = open.pop();
      if (node?.element !== Number(end)) throw new Error(`Unexpected </${end}> in "${text}"`);
      node.children.splice(0, Infinity, ...mergeText<TranslationNode>(node.children));
    } else if (fact !== undefined) push({ fact });
    else if (variable !== undefined) push({ variable });
    else if (plural !== undefined) push({ plural, branches: parseBranches(branches ?? "") });
    else throw new Error(`Unexpected "${stray}" in "${text}"; write \\${stray} for the character`);
  }
  if (open.length > 0) throw new Error(`Missing </${open.at(-1)?.element}> in "${text}"`);
  if (position < text.length) push(text.slice(position));
  return mergeText<TranslationNode>(root);
}

/** The tree of a `t("…")` string, equal to the tree of the same words written in `<T>`. */
export function templateTree(template: string): Array<MessageNode> {
  return parseMessage(template).map((node) => {
    if (typeof node === "object" && "element" in node)
      throw new Error(`t() takes plain text; use <T> for markup: "${template}"`);
    return node;
  });
}

/** Placeholders with the element that contains each, in an order siblings cannot affect. */
function placeholders(text: string): string {
  const found: Array<string> = [];
  const visit = (nodes: ReadonlyArray<TranslationNode>, parent: string): void => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if ("element" in node) {
        found.push(`<${node.element}>${parent}${node.children.length === 0 ? "/" : ""}`);
        visit(node.children, ` in <${node.element}>`);
      } else if ("fact" in node) found.push(`{fact:${node.fact}}${parent}`);
      else if ("variable" in node) found.push(`{${node.variable}}${parent}`);
      else found.push(`{${node.plural}, plural}${parent}`);
    }
  };
  visit(parseMessage(text), "");
  return found.sort().join(", ");
}

/** Why `translation` cannot stand in for `source`, or `undefined` when it can. */
export function translationProblem(source: string, translation: string): string | undefined {
  try {
    const expected = placeholders(source);
    const actual = placeholders(translation);
    return expected === actual
      ? undefined
      : `expected placeholders ${expected || "none"}, found ${actual || "none"}`;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}
