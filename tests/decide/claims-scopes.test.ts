import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { Decision } from "effect/ai";
import { afterAll, describe, expect, it } from "vitest";

import {
  carryClaims,
  claimsInput,
  claimsInputs,
  claimsRuns,
  replayClaims,
  runClaims,
  type ClaimsInput,
  type ClaimsOptions,
} from "../../src/claims";
import { fact, type Facts } from "../../src/markdown/facts";
import type { Message, PageDocument, SectionDocument } from "../../src/markdown/document";
import { mockDecisionModel, probability } from "./helpers";

const directories: Array<string> = [];
const directory = () => {
  const root = mkdtempSync(join(tmpdir(), "pagegraph-claims-scopes-"));
  directories.push(root);
  return root;
};
afterAll(() => directories.forEach((root) => rmSync(root, { recursive: true, force: true })));

const facts: Facts = {
  starterPrice: fact.money(9),
  seatLimit: fact.number(5),
  uptime: fact.text("99.9%"),
};

/** `rendered` lists the facts the copy shows through `<Fact>`; anything else is typed by hand. */
const section = (id: string, text: string, rendered: ReadonlyArray<string> = []) => {
  const message: Message = {
    hash: id,
    tree: [text],
    text,
    source: `${id}.tsx:1`,
    facts: rendered,
    audience: "all",
  };
  return {
    id,
    kind: "prose",
    claimsMarkdown: text,
    body: [{ type: "message", message }],
    items: [],
    source: `${id}.tsx:1`,
    audience: "all",
  } satisfies SectionDocument;
};
const page = (values: Facts): PageDocument => ({
  path: "/pricing",
  title: "Pricing",
  description: "Plans for teams",
  hash: "a".repeat(64),
  messages: [],
  facts: [],
  sections: [
    section("plans", "Starter costs $9.00 a month."),
    section("seats", `Invite ${values["seatLimit"]!.text} people.`, ["seatLimit"]),
    section("support", "Founders answer your email."),
  ],
});

const rules = Decision.make({
  input: claimsInput,
  decisions: {
    misstatesPrice: Decision.probability({ instructions: "Does it misstate a price?" }),
    namesCompetitor: Decision.probability({ instructions: "Does it name a competitor?" }),
  },
});
const unscoped: ClaimsOptions = {
  rules,
  model: "mock",
  context: { prices: "Prices are in USD.", voice: "Never name a competitor." },
};
const scoped: ClaimsOptions = {
  ...unscoped,
  scopes: {
    misstatesPrice: { facts: ["*Price"], context: ["prices"] },
    namesCompetitor: { facts: [], context: ["voice"] },
  },
};

/** Flags a price in the copy that no price it was given supports, and records each question. */
const check = async (root: string, values: Facts, options: ClaimsOptions) => {
  const asked: Array<string> = [];
  const report = await Effect.runPromise(
    runClaims(root, [page(values)], [], values, options).pipe(
      Effect.provide(
        mockDecisionModel((rule, state) => {
          const input = state as unknown as ClaimsInput;
          asked.push(`${input.section.id}:${rule}`);
          const stated = /\$[\d.]+/.exec(input.section.markdown)?.[0];
          const prices = Object.values(input.facts).filter(({ kind }) => kind === "money");
          return probability(
            rule === "misstatesPrice" &&
              stated !== undefined &&
              prices.length > 0 &&
              !prices.some(({ text }) => text === stated)
              ? 0.9
              : 0.1,
          );
        }),
      ),
    ),
  );
  return { asked: asked.sort(), findings: report.findings };
};
const edited = (change: Facts): Facts => ({ ...facts, ...change });

describe("claims scopes", () => {
  it("gives each rule only the facts and context it declares, plus the facts a section shows", () => {
    const [prices, competitors] = claimsRuns(directory(), [page(facts)], [], facts, scoped);
    expect(Object.keys(prices!.rules.decisions)).toEqual(["misstatesPrice"]);
    expect(prices!.inputs.map((input) => Object.keys(input.facts))).toEqual([
      ["starterPrice"],
      ["seatLimit", "starterPrice"],
      ["starterPrice"],
      ["starterPrice"],
    ]);
    expect(prices!.inputs[0]!.context).toBe("Prices are in USD.");
    expect(competitors!.inputs.map((input) => Object.keys(input.facts))).toEqual([
      [],
      ["seatLimit"],
      [],
      [],
    ]);
    expect(competitors!.inputs[0]!.context).toBe("Never name a competitor.");
  });

  it("asks again only for the questions an edited fact belongs to", async () => {
    const root = directory();
    expect((await check(root, facts, scoped)).asked).toHaveLength(8);
    expect((await check(root, edited({ uptime: fact.text("99.99%") }), scoped)).asked).toEqual([]);
    expect((await check(root, edited({ seatLimit: fact.number(6) }), scoped)).asked).toEqual([
      "seats:misstatesPrice",
      "seats:namesCompetitor",
    ]);
    const reordered = Object.fromEntries(Object.entries(facts).reverse());
    expect((await check(root, reordered, scoped)).asked).toEqual([]);
    const context = { prices: "Prices are in USD.", voice: "Competitors are fine." };
    expect((await check(root, facts, { ...scoped, context })).asked).toEqual([
      "__pagegraph:head:namesCompetitor",
      "plans:namesCompetitor",
      "seats:namesCompetitor",
      "support:namesCompetitor",
    ]);
  });

  it.each([
    ["scoped", scoped],
    ["unscoped", unscoped],
  ])("catches hand-typed copy that contradicts an edited fact (%s)", async (_name, options) => {
    const root = directory();
    expect((await check(root, facts, options)).findings).toEqual([]);
    const raised = edited({ starterPrice: fact.money(12) });
    // The section never references starterPrice, so only the rule's scope links the two.
    expect(
      await Effect.runPromise(Effect.flip(replayClaims(root, [page(raised)], [], raised, options))),
    ).toMatchObject({ _tag: "DecisionCacheMiss", inputRef: "/pricing › plans" });
    const { asked, findings } = await check(root, raised, options);
    expect(asked).toContain("plans:misstatesPrice");
    expect(findings).toEqual([
      {
        path: "/pricing",
        section: "plans",
        source: "plans.tsx:1",
        rule: "misstatesPrice",
        probability: 0.9,
      },
    ]);
  });

  it("carries answers over when rules declare scopes, but not after the facts change", async () => {
    const root = directory();
    await check(root, facts, unscoped);
    const raised = edited({ starterPrice: fact.money(12) });
    expect(await Effect.runPromise(carryClaims(root, [page(raised)], [], raised, scoped))).toBe(0);
    expect(await Effect.runPromise(carryClaims(root, [page(facts)], [], facts, scoped))).toBe(8);
    expect(await Effect.runPromise(carryClaims(root, [page(facts)], [], facts, scoped))).toBe(0);
    const report = await Effect.runPromise(replayClaims(root, [page(facts)], [], facts, scoped));
    expect(report).toMatchObject({ asked: 0, cached: 8, findings: [] });
  });

  it("keeps the questions of rules without a scope, so committed answers stay valid", async () => {
    const root = directory();
    const [run, ...rest] = claimsRuns(root, [page(facts)], [], facts, unscoped);
    expect(rest).toEqual([]);
    expect(run!.inputs).toEqual(claimsInputs([page(facts)], [], facts, unscoped));
    // Naming the parts of one context string asks the same question.
    await check(root, facts, {
      ...unscoped,
      context: "Prices are in USD.\n\nNever name a competitor.",
    });
    expect((await check(root, facts, unscoped)).asked).toEqual([]);
  });

  it("rejects a scope that names an unknown rule, fact or context", () => {
    const runs = (scopes: ClaimsOptions["scopes"]) => () =>
      claimsRuns(directory(), [page(facts)], [], facts, { ...unscoped, scopes: scopes! });
    expect(runs({ mispriced: {} })).toThrow('"mispriced" does not name a rule');
    expect(runs({ misstatesPrice: { facts: ["*Prices"] } })).toThrow("match no fact");
    expect(runs({ misstatesPrice: { context: ["policy"] } })).toThrow("does not name");
  });
});
