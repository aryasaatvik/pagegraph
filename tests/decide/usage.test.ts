import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { afterAll, describe, expect, it } from "vitest";

import { writeAnswers, type DecisionCache } from "../../src/decide/cache";
import { answerUsage, recordUsage, removeAnswers } from "../../src/decide/usage";

const directories: Array<string> = [];
const cache = (): DecisionCache => {
  const directory = mkdtempSync(join(tmpdir(), "pagegraph-usage-"));
  directories.push(directory);
  return { directory, policy: "committed" };
};
afterAll(() => directories.forEach((path) => rmSync(path, { recursive: true, force: true })));

const use = (digit: string) => ({ key: digit.repeat(64), inputRef: `/page-${digit}` });
const answer = (target: DecisionCache, digit: string) =>
  Effect.runPromise(writeAnswers(target, use(digit).key, { ok: { probability: 0.1 } }));

describe("answer usage", () => {
  it("counts an answer as unused only when no environment records it", async () => {
    const target = cache();
    for (const digit of ["1", "2", "3"]) await answer(target, digit);
    await Effect.runPromise(recordUsage(target, "build-staging/eu", [use("2")]));
    const before = await Effect.runPromise(answerUsage(target, "build-production", [use("1")]));
    expect(before).toEqual({
      environment: "build-production",
      recorded: false,
      environments: ["build-staging/eu"],
      unused: [use("3").key],
    });
    await Effect.runPromise(recordUsage(target, "build-production", [use("1")]));
    const after = await Effect.runPromise(answerUsage(target, "build-production", [use("1")]));
    expect(after).toMatchObject({
      recorded: true,
      environments: ["build-production", "build-staging/eu"],
    });
    writeFileSync(join(target.directory, "README.md"), "Reviewed answers");
    await Effect.runPromise(removeAnswers(target, after.unused));
    expect(readdirSync(target.directory).sort()).toEqual([
      `${use("1").key}.json`,
      `${use("2").key}.json`,
      "README.md",
      "usage",
    ]);
  });

  it("reads back an environment whose name starts with a dot", async () => {
    const target = cache();
    await answer(target, "1");
    await Effect.runPromise(recordUsage(target, ".preview", [use("1")]));
    expect(await Effect.runPromise(answerUsage(target, "build-production", []))).toMatchObject({
      environments: [".preview"],
      unused: [],
    });
  });

  it("notices when an environment's questions changed since it was recorded", async () => {
    const target = cache();
    await Effect.runPromise(recordUsage(target, "build-production", [use("1"), use("2")]));
    const recorded = async (...uses: ReadonlyArray<ReturnType<typeof use>>) =>
      (await Effect.runPromise(answerUsage(target, "build-production", uses))).recorded;
    expect(await recorded(use("2"), use("1"))).toBe(true);
    expect(await recorded(use("1"))).toBe(false);
    expect(await recorded(use("1"), use("2"), use("3"))).toBe(false);
  });

  it("fails on a damaged record instead of treating its answers as unused", async () => {
    const target = cache();
    await answer(target, "1");
    mkdirSync(join(target.directory, "usage"));
    writeFileSync(join(target.directory, "usage/build-staging.json"), "<<<<<<< HEAD");
    const error = await Effect.runPromise(Effect.flip(answerUsage(target, "build-production", [])));
    expect(error._tag).toBe("DecisionCacheInvalid");
    expect(error.message).toContain("build-staging.json");
  });

  it("writes one line per answer, ordered by the page it belongs to", async () => {
    const target = cache();
    await Effect.runPromise(recordUsage(target, "build-production", [use("2"), use("1")]));
    expect(readFileSync(join(target.directory, "usage/build-production.json"), "utf8")).toBe(
      `${JSON.stringify({ version: 1, answers: { [use("1").key]: "/page-1", [use("2").key]: "/page-2" } }, null, 2)}\n`,
    );
  });
});
