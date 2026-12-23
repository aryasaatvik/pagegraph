/**
 * The meaning family: whether one translation still says what its source says. It advises a
 * reviewer. `scripts/meaning.ts` measures it on a committed set of planted errors.
 */

import * as Schema from "effect/Schema";
import { Decision } from "effect/ai";

import { defineDecisionFamily } from "../run";

/** Pinned to the model that was measured. */
export const MEANING_MODEL = "typesafe/jev-1.16";
/** A difference at least this likely is reported. */
export const MEANING_CUTOFF = 0.5;

/** One source and its translation, asked about alone. */
export const MeaningInput = Schema.Struct({
  /** The translation's language, by its English name. */
  language: Schema.String,
  source: Schema.String,
  translation: Schema.String,
});
export type MeaningInput = typeof MeaningInput.Type;

const shared =
  "Compare the English source with its translation. The translation may be free: different word order, idiom, sentence breaks, local number formats and natural phrasing are fine when a customer would understand the same thing. Tags such as <0> and names in braces are placeholders.";

const difference = (question: string, same: string, changed: string) =>
  Decision.probability({
    instructions: `${shared} ${question}`,
    criteria: { false: same, true: changed },
  });

export const meaningDecision = Decision.make({
  input: MeaningInput,
  decisions: {
    amount: difference(
      "Is any price, number, quantity, date, unit or currency different, missing or added?",
      "Every amount and unit is the same.",
      "At least one amount or unit differs, such as another price, a number with a digit changed, hours for minutes, or a plan's price given as a starting price.",
    ),
    negation: difference(
      "Does the translation affirm something the source denies, or deny something it affirms?",
      "Both affirm and deny the same things, even when one says it with an opposite word.",
      "Something denied is now affirmed, or something affirmed is now denied.",
    ),
    name: difference(
      "Is a product, plan, company or feature name replaced by another name, or are two names swapped?",
      "Every name refers to the same thing. Translating a common noun is fine.",
      "A name now refers to a different product, plan or company, or two names changed places.",
    ),
    claim: difference(
      "Is a claim or promise clearly stronger or weaker than in the source?",
      "The claim is as strong as in the source.",
      "The claim changed strength, such as most to all, may to will, aim to always, reduce to eliminate, or one of the best to the best.",
    ),
    condition: difference(
      "Is a limit, condition, exception or audience that a customer would rely on dropped, added or changed?",
      "The same limits and conditions apply to the same people.",
      "A limit or condition is missing, added or different, so the offer covers more or less than in the source.",
    ),
    plural: difference(
      "Is something singular in the source plural in the translation, or the reverse, in a way that is wrong? In a {name, plural, …} message, the one branch is for exactly one, and many and other are for larger numbers.",
      "Every count agrees, and every plural branch has the right grammar for its numbers.",
      "One thing became several or several became one, or a plural branch has the wrong grammatical number.",
    ),
  },
});

export type MeaningVerdict = "same" | "changed";

/** The most likely difference decides. */
export const meaningFamily = defineDecisionFamily({
  name: "meaning",
  input: MeaningInput,
  definitionFor: () => meaningDecision,
  inputRef: ({ source, translation }) => `${source} → ${translation}`,
  evaluate: (_input, answers, cutoff): MeaningVerdict =>
    Object.values(answers).some(({ probability }) => probability >= cutoff) ? "changed" : "same",
});
