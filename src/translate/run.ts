/**
 * Run a translation plan. Each accepted translation is saved before the next call, a rejected one
 * goes back with the reason, and nothing starts that could pass the spend limit.
 */

import type * as AiError from "effect/ai/AiError";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import { parseMessage, translationProblem, type TranslationNode } from "../languages/message";
import type { PendingMessage, TranslationBatch } from "./plan";
import {
  pluralCategories,
  translationPrompt,
  type Rejection,
  type TranslationPrompt,
} from "./prompt";
import { costBound, type CallUsage, type Ledger, type ModelPrice } from "./spend";

export interface TranslationReply {
  readonly translations: ReadonlyArray<{ readonly id: string; readonly translation: string }>;
  readonly usage: CallUsage;
}
export type Ask = (prompt: TranslationPrompt) => Effect.Effect<TranslationReply, AiError.AiError>;

/** A message the model never translated usably. The file keeps what it had. */
export interface RejectedMessage {
  readonly page: string;
  readonly source: string;
  readonly problem: string;
}

export interface TranslationRun {
  readonly translated: number;
  readonly rejected: ReadonlyArray<RejectedMessage>;
  /** Why the run ended before the plan did. */
  readonly stopped?: string;
}

const ATTEMPTS = 3;
const CONCURRENCY = 4;

/** Statuses where the provider may have finished, and charged, after the connection gave up. */
const TIMEOUTS = new Set([408, 504, 524]);

/** An error status means no completion, so no charge. A lost connection leaves that unknown. */
const isRefused = ({ reason }: AiError.AiError): boolean => {
  const status = "http" in reason ? reason.http?.response?.status : undefined;
  return status !== undefined && status >= 400 && !TIMEOUTS.has(status);
};

/** The provider answered, but not with the object it was asked for. */
const isUnreadable = ({ reason }: AiError.AiError): boolean =>
  reason._tag === "StructuredOutputError" || reason._tag === "InvalidOutputError";

/** A branch the language needs and the translation lacks. The page would fall back to `other`. */
const pluralProblem = (language: string, translation: string): string | undefined => {
  const visit = (nodes: ReadonlyArray<TranslationNode>): string | undefined => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if ("element" in node) {
        const problem = visit(node.children);
        if (problem !== undefined) return problem;
      } else if ("plural" in node) {
        const { plural, branches } = node;
        const missing = pluralCategories(language).filter((name) => !Object.hasOwn(branches, name));
        if (missing.length > 0)
          return `{${plural}, plural} has no branch for ${missing.join(", ")}`;
      }
    }
    return undefined;
  };
  return visit(parseMessage(translation));
};

/** The spaces around a message separate it from what the page shows beside it. */
const withEdgesOf = (source: string, translation: string): string =>
  `${/^\s*/.exec(source)?.[0] ?? ""}${translation.trim()}${/\s*$/.exec(source)?.[0] ?? ""}`;

const checkReply = (
  language: string,
  pending: ReadonlyArray<PendingMessage>,
  reply: TranslationReply,
): {
  readonly accepted: ReadonlyMap<string, string>;
  readonly rejections: ReadonlyMap<string, Rejection>;
} => {
  const accepted = new Map<string, string>();
  const rejections = new Map<string, Rejection>();
  for (const [index, { id, source }] of pending.entries()) {
    const answers = reply.translations.filter((answer) => answer.id === String(index + 1));
    const answer = answers[0]?.translation ?? "";
    const translation = answer.trim() === "" ? "" : withEdgesOf(source, answer);
    const problem =
      answers.length > 1
        ? "the reply translated it twice"
        : translation === ""
          ? "the reply left it out"
          : (translationProblem(source, translation) ?? pluralProblem(language, translation));
    if (problem === undefined) accepted.set(id, translation);
    else rejections.set(id, { translation, problem });
  }
  return { accepted, rejections };
};

export const runTranslations = Effect.fn("Translate.run")(function* <E>(options: {
  readonly language: string;
  readonly batches: ReadonlyArray<TranslationBatch>;
  readonly system: string;
  readonly ask: Ask;
  /** What `ask` charges, when known. A limit needs it. */
  readonly price: ModelPrice | undefined;
  readonly ledger: Ledger;
  /** Write accepted translations, by message id. Never runs twice at once. */
  readonly save: (
    messages: ReadonlyArray<PendingMessage>,
    translations: ReadonlyMap<string, string>,
  ) => Effect.Effect<void, E>;
}) {
  const { language, batches, system, ask, price, ledger, save } = options;
  let translated = 0;
  let stopped: string | undefined;
  const rejected: Array<RejectedMessage> = [];
  const saving = yield* Semaphore.make(1);

  /** One call, or `undefined` when it does not fit under the limit. */
  const call = (prompt: TranslationPrompt) =>
    Effect.gen(function* () {
      const bound = price === undefined ? 0 : costBound(prompt, price);
      if (!ledger.allows(bound)) return undefined;
      return yield* ask(prompt).pipe(
        Effect.tap(({ usage }) => Effect.sync(() => ledger.record(usage, bound))),
        Effect.tapError((error) => {
          if (!isRefused(error)) ledger.record(undefined, bound);
          return Effect.logWarning(error.message);
        }),
      );
    }).pipe(
      Effect.retry({
        while: (error) => error.isRetryable && !isUnreadable(error),
        times: 2,
        schedule: Schedule.exponential("1 second"),
      }),
    );

  const translateBatch = Effect.fn("Translate.batch")(function* (batch: TranslationBatch) {
    let pending = batch.messages;
    let rejections: ReadonlyMap<string, Rejection> = new Map();
    for (let attempt = 0; attempt < ATTEMPTS && pending.length > 0; attempt++) {
      if (stopped !== undefined) return;
      const result = yield* Effect.result(
        call(translationPrompt(system, batch, pending, rejections)),
      );
      if (Result.isFailure(result)) {
        const error = result.failure;
        if (!isUnreadable(error)) {
          stopped ??= error.message;
          return;
        }
        const problem = "the reply was not the JSON it was asked for, or was cut short";
        rejections = new Map(pending.map(({ id }) => [id, { translation: "", problem }]));
        continue;
      }
      if (result.success === undefined) {
        stopped ??= `The next call could pass the $${ledger.limit} limit.`;
        return;
      }
      const checked = checkReply(language, pending, result.success);
      if (checked.accepted.size > 0) yield* saving.withPermit(save(pending, checked.accepted));
      translated += checked.accepted.size;
      rejections = checked.rejections;
      pending = pending.filter(({ id }) => rejections.has(id));
    }
    for (const { id, source } of pending)
      rejected.push({
        page: batch.page.path,
        source,
        problem: rejections.get(id)?.problem ?? "no reply",
      });
  });

  // One at a time under a limit: calls in flight would each hold back their full bound.
  yield* Effect.forEach(batches, translateBatch, {
    concurrency: ledger.limit === undefined ? CONCURRENCY : 1,
    discard: true,
  });
  return {
    translated,
    rejected,
    ...(stopped === undefined ? {} : { stopped }),
  } satisfies TranslationRun;
});
