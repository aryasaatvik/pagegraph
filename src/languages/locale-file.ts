/** `pagegraph/locales/<language>.json`: committed translations of a language's pages. */

import * as Schema from "effect/Schema";

import { MESSAGE_KEY_LENGTH } from "./key";
import { messageId, parseMessage, translationProblem } from "./message";
import { earlierWordings, type EarlierWording } from "./revisions";

const LocaleMessage = Schema.Struct({
  /** The English, as a translator reads it. Its id covers the tags and links this text omits. */
  source: Schema.String,
  /** Empty until translated. */
  translation: Schema.String,
  /** The translation a person approved, word for word. Changing either text ends the approval. */
  reviewed: Schema.String,
  /** Pages that render the message, maintained by the build. */
  pages: Schema.Array(Schema.String),
});
export type LocaleMessage = typeof LocaleMessage.Type;

export const LocaleFile = Schema.Struct({
  version: Schema.Literal(1),
  messages: Schema.Record(Schema.String, LocaleMessage),
});
export type LocaleFile = typeof LocaleFile.Type;

export const emptyLocale: LocaleFile = { version: 1, messages: {} };

export const decodeLocale = (json: string): LocaleFile =>
  Schema.decodeUnknownSync(Schema.fromJsonString(LocaleFile))(json, {
    onExcessProperty: "error",
  });

export const encodeLocale = (locale: LocaleFile): string => `${JSON.stringify(locale, null, 2)}\n`;

/** One rendered page's messages, in the order they appear. */
export interface PageCopy {
  readonly path: string;
  readonly messages: ReadonlyArray<{ readonly id: string; readonly source: string }>;
  /** Copy that cannot be a message, and why. */
  readonly problems: ReadonlyArray<string>;
}

/**
 * Record which pages render each message. Keeps translations, including those no page uses now.
 * Entries keep their place and new ones follow, so the order copy renders in never makes a diff.
 */
export function updateLocale(locale: LocaleFile, pages: ReadonlyArray<PageCopy>): LocaleFile {
  const messages: Record<string, LocaleMessage> = {};
  for (const [id, message] of Object.entries(locale.messages))
    messages[id] = { ...message, pages: [] };
  for (const page of pages) {
    for (const { id, source } of page.messages) {
      const { translation = "", reviewed = "", pages: paths = [] } = messages[id] ?? {};
      messages[id] = { source, translation, reviewed, pages: [...paths, page.path] };
    }
  }
  return { version: 1, messages };
}

/** A message that is not ready to publish. A draft reports it; a live language fails the build. */
export interface LocaleGap {
  /** `stale` is a missing translation whose English is a clear edit of a translated message. */
  readonly reason: "missing" | "stale" | "invalid" | "unreviewed";
  readonly source: string;
  readonly pages: ReadonlyArray<string>;
  /** What is wrong, for the author. */
  readonly problem: string;
  readonly previous?: EarlierWording;
}

/** Only this exact text was approved, so an edit to either side needs a new review. */
export const isReviewed = ({ translation, reviewed }: LocaleMessage): boolean =>
  translation !== "" && translation === reviewed;

/** Messages that are not ready to publish on the pages that render them. */
export function localeGaps(locale: LocaleFile): ReadonlyArray<LocaleGap> {
  const earlier = earlierWordings(locale.messages);
  return Object.entries(locale.messages).flatMap(([id, message]): ReadonlyArray<LocaleGap> => {
    const { source, translation, pages } = message;
    if (pages.length === 0) return [];
    if (translation === "") {
      const previous = earlier.get(id);
      return previous === undefined
        ? [{ reason: "missing", source, pages, problem: "no translation" }]
        : [
            {
              reason: "stale",
              source,
              pages,
              problem: `English changed since this was translated; it was ${JSON.stringify(previous.source)}`,
              previous,
            },
          ];
    }
    const problem = translationProblem(source, translation);
    if (problem !== undefined)
      return [{ reason: "invalid", source, pages, problem: `invalid translation: ${problem}` }];
    if (isReviewed(message)) return [];
    return [
      {
        reason: "unreviewed",
        source,
        pages,
        problem:
          message.reviewed === ""
            ? "translation not reviewed"
            : "translation changed since it was reviewed",
      },
    ];
  });
}

/** Remove messages no page renders, except an earlier wording a changed message still needs. */
export function pruneLocale(locale: LocaleFile): {
  readonly locale: LocaleFile;
  readonly removed: ReadonlyArray<LocaleMessage>;
  readonly kept: number;
} {
  const needed = new Set([...earlierWordings(locale.messages).values()].map(({ id }) => id));
  const messages: Record<string, LocaleMessage> = {};
  const removed: Array<LocaleMessage> = [];
  let kept = 0;
  for (const [id, message] of Object.entries(locale.messages)) {
    if (message.pages.length > 0) messages[id] = message;
    else if (needed.has(id)) {
      messages[id] = message;
      kept++;
    } else removed.push(message);
  }
  return { locale: { version: 1, messages }, removed, kept };
}

/** The usable translation of plain declared text, such as a page's title. */
export function translateText(locale: LocaleFile, text: string): string | undefined {
  const message = locale.messages[messageId([text])];
  if (message === undefined || message.translation === "") return undefined;
  if (translationProblem(message.source, message.translation) !== undefined) return undefined;
  return parseMessage(message.translation).join("");
}

/** The translations one page needs, or every usable one when `path` is undefined. */
export function pageMessages(locale: LocaleFile, path?: string): Record<string, string> {
  const messages: Record<string, string> = {};
  for (const [id, message] of Object.entries(locale.messages)) {
    if (path !== undefined && !message.pages.includes(path)) continue;
    if (message.translation === "") continue;
    if (translationProblem(message.source, message.translation) !== undefined) continue;
    messages[id.slice(0, MESSAGE_KEY_LENGTH)] = message.translation;
  }
  return messages;
}
