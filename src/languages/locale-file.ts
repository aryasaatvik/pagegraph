/** `pagegraph/locales/<language>.json`: committed translations of a language's pages. */

import * as Schema from "effect/Schema";

import { MESSAGE_KEY_LENGTH } from "./key";
import { translationProblem } from "./message";

const LocaleMessage = Schema.Struct({
  /** The English, as a translator reads it. Its id covers the tags and links this text omits. */
  source: Schema.String,
  /** Empty until translated. */
  translation: Schema.String,
  reviewed: Schema.Boolean,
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
      const { translation = "", reviewed = false, pages: paths = [] } = messages[id] ?? {};
      messages[id] = { source, translation, reviewed, pages: [...paths, page.path] };
    }
  }
  return { version: 1, messages };
}

export interface LocaleGaps {
  readonly missing: ReadonlyArray<LocaleMessage>;
  readonly invalid: ReadonlyArray<LocaleMessage & { readonly problem: string }>;
}

/** Messages a page renders in English because their translation is absent or breaks a placeholder. */
export function localeGaps(locale: LocaleFile): LocaleGaps {
  const used = Object.values(locale.messages).filter((message) => message.pages.length > 0);
  return {
    missing: used.filter((message) => message.translation === ""),
    invalid: used.flatMap((message) => {
      const problem =
        message.translation === ""
          ? undefined
          : translationProblem(message.source, message.translation);
      return problem === undefined ? [] : [{ ...message, problem }];
    }),
  };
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
