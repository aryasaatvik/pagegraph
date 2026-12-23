/**
 * Answer cache keyed by {@link cacheKey}: one JSON file per key in a directory.
 *
 * Only model answers are cached; verdicts are recomputed from answers and the
 * current threshold, so changing a threshold never serves a stale verdict.
 *
 * Two policies:
 * - `scratch`: a working cache for agentic runs. A missing, unreadable, or
 *   malformed file is a miss, and the provider answers again.
 * - `committed`: answers reviewed and committed with the code they judge, read
 *   by gates that replay without a model. Only absence is a miss; an unreadable
 *   or malformed file fails, so a corrupted answer can never pass silently.
 *   Writes are atomic, so an interrupted refresh cannot leave a partial file.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Decision from "effect/ai/Decision";

import { CachedAnswers } from "./answers";

export type DecisionCachePolicy = "scratch" | "committed";

export interface DecisionCache {
  readonly directory: string;
  readonly policy: DecisionCachePolicy;
}

/** A committed answer that exists but cannot be trusted. */
export class DecisionCacheInvalid extends Data.TaggedError("DecisionCacheInvalid")<{
  readonly file: string;
  readonly message: string;
}> {}

export const answerFile = (cache: DecisionCache, key: string): string =>
  join(cache.directory, `${key}.json`);

/**
 * Cached answers for `key`, decoded through {@link CachedAnswers}, or
 * `undefined` on a miss. Decoding drops answers and fields the definition does
 * not ask for. Under `committed`, an unreadable or mismatched file fails
 * instead of missing.
 */
export const readAnswers = <D extends Record<string, Decision.Any>>(
  cache: DecisionCache,
  key: string,
  decisions: D,
): Effect.Effect<Decision.Answers<D> | undefined, DecisionCacheInvalid> =>
  Effect.gen(function* () {
    const file = answerFile(cache, key);
    if (!existsSync(file)) return undefined;
    const invalid = (reason: string) =>
      cache.policy === "scratch"
        ? Effect.succeed(undefined)
        : Effect.fail(
            new DecisionCacheInvalid({
              file,
              message: `Committed decision answers in ${file} ${reason}; re-ask them and commit the result.`,
            }),
          );
    const parsed = yield* Effect.try({
      try: () => readFileSync(file, "utf8"),
      catch: () => file,
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))),
      Effect.option,
    );
    if (Option.isNone(parsed)) return yield* invalid("are not readable JSON");
    return yield* Schema.decodeUnknownEffect(CachedAnswers(decisions))(parsed.value).pipe(
      Effect.catchTag("SchemaError", () => invalid("do not match the decision definition")),
    );
  });

/** Replace `file` in one rename, so an interrupted write cannot leave a partial file. */
export const replaceFile = (file: string, contents: string): void => {
  const directory = dirname(file);
  mkdirSync(directory, { recursive: true });
  // Stage beside the target so the rename stays on one filesystem.
  const staging = mkdtempSync(join(directory, ".answer-"));
  try {
    const staged = join(staging, "answer.json");
    writeFileSync(staged, contents, "utf8");
    renameSync(staged, file);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

/** Persist answers for `key`, creating the directory on first write. */
export const writeAnswers = (
  cache: DecisionCache,
  key: string,
  answers: unknown,
): Effect.Effect<void> =>
  Effect.sync(() => {
    const contents = `${JSON.stringify(answers, null, 2)}\n`;
    if (cache.policy === "scratch") {
      mkdirSync(cache.directory, { recursive: true });
      writeFileSync(answerFile(cache, key), contents, "utf8");
      return;
    }
    replaceFile(answerFile(cache, key), contents);
  });
