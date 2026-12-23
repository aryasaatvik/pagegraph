/** What `pagegraph translate` will ask for: messages grouped by the page a visitor reads them on. */

import type { SeoGraph } from "../core/graph";
import { isReviewed, type LocaleFile } from "../languages/locale-file";
import { earlierWordings, type EarlierWording } from "../languages/revisions";
import type { Facts } from "../markdown/facts";

export interface PendingMessage {
  readonly id: string;
  readonly source: string;
  /** What the file holds now. Saving stops if it changed since. */
  readonly current: string;
  readonly previous?: EarlierWording;
}

/** A message near the ones to translate, with its translation when there is one. */
export interface PageLine {
  readonly id: string;
  readonly source: string;
  readonly translation?: string;
}

/** One call's worth of a page. */
export interface TranslationBatch {
  readonly page: {
    readonly path: string;
    readonly title?: string | undefined;
    readonly description?: string | undefined;
  };
  readonly messages: ReadonlyArray<PendingMessage>;
  /** The page's copy around `messages`, which it includes, in file order. */
  readonly lines: ReadonlyArray<PageLine>;
  /** English text of the facts those messages show. */
  readonly facts: Readonly<Record<string, string>>;
}

export interface TranslationPlan {
  readonly batches: ReadonlyArray<TranslationBatch>;
  /** Only a link or tag changed: the earlier translation still fits, word for word. */
  readonly reused: ReadonlyArray<PendingMessage & { readonly previous: EarlierWording }>;
}

const BATCH_MESSAGES = 40;
const BATCH_CHARACTERS = 4000;
const NEIGHBOURS = 20;

export const countWords = (source: string): number =>
  source.replace(/\{[^{}]*\}|<\/?\d+\/?>/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu)
    ?.length ?? 0;

/** Split a page's messages where one more would make the call too large. */
function chunk(messages: ReadonlyArray<PendingMessage>): Array<Array<PendingMessage>> {
  const chunks: Array<Array<PendingMessage>> = [];
  let characters = 0;
  for (const message of messages) {
    const last = chunks.at(-1);
    characters += message.source.length;
    if (last === undefined || last.length >= BATCH_MESSAGES || characters > BATCH_CHARACTERS) {
      chunks.push([message]);
      characters = message.source.length;
    } else last.push(message);
  }
  return chunks;
}

/**
 * Plan `pages` in order. A message on several pages is translated once, on the first.
 * `replaceable` admits an unreviewed translation; a reviewed one is never planned.
 */
export function planTranslations(options: {
  readonly graph: SeoGraph;
  readonly facts: Facts;
  readonly locale: LocaleFile;
  readonly pages: ReadonlyArray<string>;
  readonly replaceable: (id: string, translation: string) => boolean;
}): TranslationPlan {
  const { graph, facts, locale, pages, replaceable } = options;
  const earlier = earlierWordings(locale.messages);
  const planned = new Set<string>();
  const batches: Array<TranslationBatch> = [];
  const reused: Array<PendingMessage & { readonly previous: EarlierWording }> = [];
  for (const path of pages) {
    const page = Object.entries(locale.messages).filter(([, message]) =>
      message.pages.includes(path),
    );
    const pending: Array<PendingMessage> = [];
    for (const [id, message] of page) {
      const { source, translation } = message;
      if (planned.has(id) || isReviewed(message)) continue;
      if (translation !== "" && !replaceable(id, translation)) continue;
      planned.add(id);
      const previous = earlier.get(id);
      if (previous === undefined) pending.push({ id, source, current: translation });
      else if (previous.source === source)
        reused.push({ id, source, current: translation, previous });
      else pending.push({ id, source, current: translation, previous });
    }
    const replacing = new Set(pending.map(({ id }) => id));
    const lines = page.map(([id, { source, translation }]): PageLine =>
      translation === "" || replacing.has(id) ? { id, source } : { id, source, translation },
    );
    const head = graph.nodes.get(path)?.head;
    for (const messages of chunk(pending)) {
      const positions = messages.map(({ id }) => lines.findIndex((line) => line.id === id));
      const text = messages.map(({ source }) => source).join("\n");
      batches.push({
        page: { path, title: head?.title, description: head?.description },
        messages,
        lines: lines.slice(
          Math.max(0, Math.min(...positions) - NEIGHBOURS),
          Math.max(...positions) + NEIGHBOURS + 1,
        ),
        facts: Object.fromEntries(
          [...text.matchAll(/\{fact:([^{}]+)\}/g)].flatMap(([, id = ""]) => {
            const fact = facts[id];
            return fact === undefined ? [] : [[id, fact.text]];
          }),
        ),
      });
    }
  }
  return { batches, reused };
}
