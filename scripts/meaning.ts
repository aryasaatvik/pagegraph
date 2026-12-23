/**
 * Measure the meaning check on a committed set of planted errors and faithful translations.
 *
 *   bun scripts/meaning.ts --estimate          what asking would cost, without credentials
 *   bun scripts/meaning.ts --ask [--limit 1]   ask for answers not committed yet
 *   bun scripts/meaning.ts                     replay the committed answers
 *
 * `--set development` uses the pairs the questions were written against. The rest measure them.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { answerFile, type DecisionCache } from "../src/decide/cache";
import { meaningFamily, type MeaningInput } from "../src/decide/families/meaning";
import { decisionModelLayer } from "../src/decide/provider";
import { decisionUses, replayDecisions, runDecisions } from "../src/decide/run";

/** Pinned, so an answer always comes from the model that was measured. */
export const MODEL = "typesafe/jev-1.16";
/** Fixed before measuring. */
export const CUTOFF = 0.5;
export const BAR = { caught: 0.9, falseAlarms: 0.05 };
/** Dollars per input token. Output is free. Read from OpenRouter's model list. */
const INPUT_PRICE = 0.021 / 1_000_000;
/** Stop asking before this much could be spent. */
const SPEND_LIMIT = 0.05;

const Pair = Schema.Struct({
  kind: Schema.String,
  source: Schema.String,
  faithful: Schema.String,
  free: Schema.optionalKey(Schema.Boolean),
  planted: Schema.optionalKey(Schema.String),
});
const ErrorSet = Schema.Struct({
  language: Schema.String,
  development: Schema.Array(Pair),
  measured: Schema.Array(Pair),
});

const fixtures = path.join(import.meta.dirname, "../tests/fixtures/meaning");
export const cache: DecisionCache = {
  directory: path.join(fixtures, "answers"),
  policy: "committed",
};
export const errorSet = Schema.decodeUnknownSync(Schema.fromJsonString(ErrorSet))(
  readFileSync(path.join(fixtures, "es.json"), "utf8"),
);

export interface Trial {
  readonly input: MeaningInput;
  readonly kind: string;
  readonly planted: boolean;
}

export const trials = (set: "development" | "measured"): ReadonlyArray<Trial> =>
  errorSet[set].flatMap(({ kind, source, faithful, planted, free }) => [
    {
      kind: free === true ? "faithful, free" : "faithful",
      planted: false,
      input: { language: "Spanish", source, translation: faithful },
    },
    ...(planted === undefined
      ? []
      : [{ kind, planted: true, input: { language: "Spanish", source, translation: planted } }]),
  ]);

const options = (chosen: ReadonlyArray<Trial>) => ({
  family: meaningFamily,
  inputs: chosen.map(({ input }) => input),
  model: MODEL,
  threshold: CUTOFF,
  cache,
});

/** Verdicts from the committed answers, in the order of `chosen`. */
export const replay = (chosen: ReadonlyArray<Trial>) =>
  Effect.runPromise(replayDecisions(options(chosen))).then(({ resolved }) =>
    chosen.map((trial, index) => ({ ...trial, record: resolved[index]! })),
  );

export const summarize = (results: Awaited<ReturnType<typeof replay>>) => {
  const kinds: Record<string, { flagged: number; total: number }> = {};
  for (const { kind, record } of results) {
    const row = (kinds[kind] ??= { flagged: 0, total: 0 });
    row.total++;
    if (record.verdict === "changed") row.flagged++;
  }
  const rate = (planted: boolean): number => {
    const group = results.filter((result) => result.planted === planted);
    return group.filter(({ record }) => record.verdict === "changed").length / group.length;
  };
  return { kinds, caught: rate(true), falseAlarms: rate(false) };
};

/** The most tokens one pair can use: the questions are sent once, in full. */
const tokenBound = (input: MeaningInput): number =>
  Buffer.byteLength(JSON.stringify([meaningFamily.definitionFor(input).decisions, input])) + 1000;

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      set: { type: "string", default: "measured" },
      estimate: { type: "boolean", default: false },
      ask: { type: "boolean", default: false },
      limit: { type: "string" },
    },
  });
  if (values.set !== "development" && values.set !== "measured")
    throw new Error("--set is development or measured");
  const all = trials(values.set);
  const uses = decisionUses(options(all));
  const unanswered = all
    .filter((_, index) => !existsSync(answerFile(cache, uses[index]!.key)))
    .slice(0, values.limit === undefined ? undefined : Number(values.limit));
  const bound = unanswered.reduce((sum, { input }) => sum + tokenBound(input), 0) * INPUT_PRICE;
  if (values.estimate || values.ask)
    console.log(
      `${unanswered.length} of ${all.length} pairs to ask · at most $${bound.toFixed(4)}`,
    );
  if (values.estimate) return;
  if (values.ask && unanswered.length > 0) {
    if (bound > SPEND_LIMIT) throw new Error(`That could pass the $${SPEND_LIMIT} limit`);
    const report = await Effect.runPromise(
      runDecisions(options(unanswered)).pipe(Effect.provide(decisionModelLayer(MODEL))),
    );
    const tokens = report.resolved.reduce((sum, { usage }) => sum + (usage?.inputTokens ?? 0), 0);
    console.log(`Asked with ${tokens} tokens · $${(tokens * INPUT_PRICE).toFixed(5)}`);
    if (values.limit !== undefined) return;
  }
  const results = await replay(all);
  const { kinds, caught, falseAlarms } = summarize(results);
  console.table(kinds);
  const percent = (rate: number): string => `${(rate * 100).toFixed(1)}%`;
  console.log(`Caught ${percent(caught)} · false alarms ${percent(falseAlarms)}`);
  for (const { planted, kind, record } of results)
    if (planted !== (record.verdict === "changed"))
      console.log(`${planted ? "missed" : "false alarm"} (${kind}): ${record.inputRef}`);
};

if (import.meta.main) await main();
