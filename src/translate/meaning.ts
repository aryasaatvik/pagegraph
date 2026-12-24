/** Which translations may not mean what their English says, for a reviewer to look at first. */

import { existsSync } from "node:fs";
import { resolve } from "node:path";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { OpenRouterConfig } from "../config";
import { answerFile, type DecisionCache } from "../decide/cache";
import {
  MEANING_CUTOFF,
  MEANING_MODEL,
  meaningFamily,
  meaningDecision,
  type MeaningInput,
} from "../decide/families/meaning";
import { apiKey, decisionModelLayer } from "../decide/provider";
import { decisionUses, replayDecisions, runDecisions } from "../decide/run";
import type * as Decision from "effect/ai/Decision";
import { languageName } from "./prompt";
import { Ledger, type ModelPrice } from "./spend";

export interface TranslatedText {
  readonly language: string;
  readonly source: string;
  readonly translation: string;
}

/** Not every question was asked. */
export class MeaningStopped extends Data.TaggedError("MeaningStopped")<{
  readonly message: string;
}> {}

const meaningRun = (root: string, texts: ReadonlyArray<TranslatedText>) => ({
  family: meaningFamily,
  inputs: texts.map(({ language, source, translation }) => ({
    language: languageName(language),
    source,
    translation,
  })),
  model: MEANING_MODEL,
  threshold: MEANING_CUTOFF,
  cache: {
    directory: resolve(root, ".pagegraph/decisions/meaning"),
    policy: "committed",
  } satisfies DecisionCache,
});

/** Bytes the message framing adds to a request. */
const REQUEST_OVERHEAD = 1000;
const CONCURRENCY = 4;

/** The most a question can cost: no tokenizer makes more tokens than there are bytes. */
const questionBound = (input: MeaningInput, price: ModelPrice): number =>
  (Buffer.byteLength(JSON.stringify([meaningDecision.decisions, input])) + REQUEST_OVERHEAD) *
  price.input;

/** Dollars per token through OpenRouter, or `undefined` when it does not say. */
const meaningPrice = Effect.gen(function* () {
  // With only a TypeSafe key the questions do not go through OpenRouter.
  if (Option.isNone(yield* apiKey("OPENROUTER_API_KEY").pipe(Effect.orDie))) return undefined;
  const { fetchModels } = yield* Effect.promise(() => import("./provider"));
  const models = yield* fetchModels("all").pipe(
    Effect.catch((error) =>
      Effect.logWarning(`Could not read OpenRouter's model list: ${error.message}`).pipe(
        Effect.as(undefined),
      ),
    ),
  );
  return models?.get(MEANING_MODEL)?.price;
});

/**
 * Each text's likely differences, with their probabilities. Answers are committed as they arrive,
 * so only a new translation needs a model, and a run the limit stopped continues where it was.
 */
export const checkMeaning = Effect.fn("Translate.checkMeaning")(function* (
  root: string,
  texts: ReadonlyArray<TranslatedText>,
  { openrouter, limit }: { openrouter?: OpenRouterConfig | undefined; limit?: number | undefined },
) {
  const options = meaningRun(root, texts);
  const ledger = new Ledger(limit);
  const unanswered = new Map(
    decisionUses(options).flatMap(({ key }, index) =>
      existsSync(answerFile(options.cache, key)) ? [] : [[key, options.inputs[index]!] as const],
    ),
  );
  if (unanswered.size > 0) {
    const layer = decisionModelLayer(MEANING_MODEL, openrouter);
    // Report a missing key before anything about the price.
    yield* Effect.void.pipe(Effect.provide(layer));
    const price = yield* meaningPrice;
    if (limit !== undefined && price === undefined)
      return yield* new MeaningStopped({
        message: `--max-cost needs the price of "${MEANING_MODEL}", which OpenRouter's model list did not give.`,
      });
    const ask = Effect.fnUntraced(function* (input: MeaningInput) {
      const bound = price === undefined ? 0 : questionBound(input, price);
      if (!ledger.allows(bound))
        return yield* new MeaningStopped({
          message: `Stopped early after ${ledger.usage.calls} call(s): the next question could pass the $${ledger.limit} limit. Answers so far are saved; run the command again to continue.`,
        });
      const { resolved, review } = yield* runDecisions({ ...options, inputs: [input] });
      const usage = [...resolved, ...review][0]?.usage;
      const inputTokens = usage?.inputTokens;
      const outputTokens = usage?.outputTokens ?? 0;
      ledger.record(
        {
          inputTokens: inputTokens ?? 0,
          outputTokens,
          cost:
            price === undefined || inputTokens === undefined
              ? undefined
              : inputTokens * price.input + outputTokens * price.output,
        },
        bound,
      );
    });
    yield* Effect.forEach(unanswered.values(), ask, {
      // One at a time under a limit, so each call sees what the ones before it cost.
      concurrency: limit === undefined ? CONCURRENCY : 1,
      discard: true,
    }).pipe(Effect.provide(layer));
  }
  const report = yield* replayDecisions(options);
  const differences = report.resolved.map(({ answers }) =>
    Object.fromEntries(
      Object.entries(answers as Decision.Answers<typeof meaningDecision.decisions>).flatMap(
        ([difference, { probability }]) =>
          probability >= MEANING_CUTOFF ? [[difference, probability] as const] : [],
      ),
    ),
  );
  return { differences, usage: ledger.usage };
});

/** The committed answers `texts` use, and where they are. */
export const meaningAnswersInUse = (root: string, texts: ReadonlyArray<TranslatedText>) => {
  const options = meaningRun(root, texts);
  return { cache: options.cache, uses: decisionUses(options) };
};
