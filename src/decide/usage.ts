/**
 * Which committed answers are still in use. One cache directory serves every
 * environment an app checks (its production build, its dev server, a preview),
 * and one run sees only its own questions. Each environment therefore records
 * the answers it uses in `usage/<environment>.json` beside them, and an answer
 * is unused only when no record names it.
 *
 * Only a run over an environment's whole set of questions may record its use:
 * recording a subset would make the rest look unused.
 */

import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { answerFile, DecisionCacheInvalid, replaceFile, type DecisionCache } from "./cache";
import type { DecisionUse } from "./run";

/** Answer keys with the input each one answers, so a reviewer can find the copy behind a file. */
const UsageRecord = Schema.Struct({
  version: Schema.Literal(1),
  answers: Schema.Record(Schema.String, Schema.String),
});

const ANSWER_FILE = /^([0-9a-f]{64})\.json$/;

const usageDirectory = (cache: DecisionCache) => join(cache.directory, "usage");
/** A leading dot is escaped too: hidden files here are the system's or a write in progress. */
const usageFile = (cache: DecisionCache, environment: string) =>
  join(usageDirectory(cache), `${encodeURIComponent(environment).replace(/^\./, "%2E")}.json`);

/** Sorted by input, so an edited page changes adjacent lines. */
const encodeUses = (uses: ReadonlyArray<DecisionUse>): string => {
  const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  const answers = Object.fromEntries(
    uses
      .toSorted((a, b) => compare(a.inputRef, b.inputRef) || compare(a.key, b.key))
      .map((use) => [use.key, use.inputRef]),
  );
  return `${JSON.stringify({ version: 1, answers }, null, 2)}\n`;
};

const readRecords = (
  cache: DecisionCache,
): Effect.Effect<ReadonlyMap<string, ReadonlyArray<DecisionUse>>, DecisionCacheInvalid> =>
  Effect.gen(function* () {
    const directory = usageDirectory(cache);
    const records = new Map<string, ReadonlyArray<DecisionUse>>();
    if (!existsSync(directory)) return records;
    for (const name of readdirSync(directory).sort()) {
      if (name.startsWith(".") || !name.endsWith(".json")) continue;
      const file = join(directory, name);
      // Reading a damaged record as empty would make the answers it protects look unused.
      const record = yield* Effect.try({
        try: () => ({
          environment: decodeURIComponent(name.slice(0, -".json".length)),
          ...Schema.decodeUnknownSync(Schema.fromJsonString(UsageRecord))(
            readFileSync(file, "utf8"),
          ),
        }),
        catch: () =>
          new DecisionCacheInvalid({
            file,
            message: `The answer usage record ${file} is not valid; restore it from Git or delete it and check that environment again.`,
          }),
      });
      records.set(
        record.environment,
        Object.entries(record.answers).map(([key, inputRef]) => ({ key, inputRef })),
      );
    }
    return records;
  });

export interface AnswerUsage {
  readonly environment: string;
  /** Whether this environment's record names exactly the answers it uses now. */
  readonly recorded: boolean;
  /** Every environment with a record. Their answers count as used. */
  readonly environments: ReadonlyArray<string>;
  /** Keys of committed answers that neither this environment nor any record uses. */
  readonly unused: ReadonlyArray<string>;
}

/** Compare the committed answers with `uses`, all the questions `environment` asks. Read-only. */
export const answerUsage = (
  cache: DecisionCache,
  environment: string,
  uses: ReadonlyArray<DecisionUse>,
): Effect.Effect<AnswerUsage, DecisionCacheInvalid> =>
  Effect.gen(function* () {
    const records = yield* readRecords(cache);
    const used = new Set([...uses, ...[...records.values()].flat()].map((use) => use.key));
    const files = existsSync(cache.directory) ? readdirSync(cache.directory) : [];
    const own = records.get(environment);
    return {
      environment,
      recorded: own !== undefined && encodeUses(own) === encodeUses(uses),
      environments: [...records.keys()],
      unused: files.flatMap((name) => {
        const key = ANSWER_FILE.exec(name)?.[1];
        return key === undefined || used.has(key) ? [] : [key];
      }),
    };
  });

/** Record `uses`, all the questions `environment` asks, in place of its previous record. */
export const recordUsage = (
  cache: DecisionCache,
  environment: string,
  uses: ReadonlyArray<DecisionUse>,
): Effect.Effect<void> =>
  Effect.sync(() => replaceFile(usageFile(cache, environment), encodeUses(uses)));

/** Delete answers by key. */
export const removeAnswers = (
  cache: DecisionCache,
  keys: ReadonlyArray<string>,
): Effect.Effect<void> =>
  Effect.sync(() => {
    for (const key of keys) rmSync(answerFile(cache, key), { force: true });
  });
