import { describe, expect, it } from "vitest";

import { BAR, errorSet, replay, summarize, trials } from "../../scripts/meaning";
import { translationProblem } from "../../src/languages/message";

describe("the Spanish error set", () => {
  const measured = trials("measured");

  it("covers eight kinds of error and free translations", () => {
    const kinds = new Map<string, number>();
    for (const { kind } of measured) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    expect(Object.fromEntries(kinds)).toEqual({
      faithful: 39,
      "faithful, free": 21,
      price: 6,
      number: 6,
      unit: 6,
      negation: 6,
      name: 6,
      strength: 6,
      condition: 6,
      plural: 6,
    });
  });

  it("holds only pairs the structural check accepts", () => {
    for (const { input } of [...measured, ...trials("development")])
      expect([input.translation, translationProblem(input.source, input.translation)]).toEqual([
        input.translation,
        undefined,
      ]);
  });

  it("measures on copy the questions were not written against", () => {
    const seen = new Set(errorSet.development.map(({ source }) => source));
    expect(errorSet.measured.filter(({ source }) => seen.has(source))).toEqual([]);
  });

  it("passes the bar from its committed answers", async () => {
    const { caught, falseAlarms } = summarize(await replay(measured));
    expect(caught).toBeGreaterThanOrEqual(BAR.caught);
    expect(falseAlarms).toBeLessThanOrEqual(BAR.falseAlarms);
  });
});
