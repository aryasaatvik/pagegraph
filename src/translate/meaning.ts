/** Which translations may not mean what their English says, for a reviewer to look at first. */

import { resolve } from "node:path";

import * as Effect from "effect/Effect";

import type { OpenRouterConfig } from "../config";
import type { DecisionCache } from "../decide/cache";
import {
  MEANING_CUTOFF,
  MEANING_MODEL,
  meaningFamily,
  type meaningDecision,
} from "../decide/families/meaning";
import { decisionModelLayer } from "../decide/provider";
import { decisionUses, replayDecisions, runDecisions } from "../decide/run";
import type * as Decision from "effect/ai/Decision";
import { languageName } from "./prompt";

export interface TranslatedText {
  readonly language: string;
  readonly source: string;
  readonly translation: string;
}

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

/**
 * Each text's likely differences, with their probabilities. Answers are committed, so only a new
 * translation needs a model.
 */
export const checkMeaning = Effect.fn("Translate.checkMeaning")(function* (
  root: string,
  texts: ReadonlyArray<TranslatedText>,
  openrouter?: OpenRouterConfig,
) {
  const options = meaningRun(root, texts);
  const report = yield* replayDecisions(options).pipe(
    Effect.catchTag("DecisionCacheMiss", () =>
      runDecisions(options).pipe(Effect.provide(decisionModelLayer(MEANING_MODEL, openrouter))),
    ),
  );
  return report.resolved.map(({ answers }) =>
    Object.fromEntries(
      Object.entries(answers as Decision.Answers<typeof meaningDecision.decisions>).flatMap(
        ([difference, { probability }]) =>
          probability >= MEANING_CUTOFF ? [[difference, probability] as const] : [],
      ),
    ),
  );
});

/** The committed answers `texts` use, and where they are. */
export const meaningAnswersInUse = (root: string, texts: ReadonlyArray<TranslatedText>) => {
  const options = meaningRun(root, texts);
  return { cache: options.cache, uses: decisionUses(options) };
};
