import { resolve } from "node:path";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { DecisionCacheInvalid, type DecisionCache } from "./decide/cache";

import type { PageHead } from "./core/page-heads";
import {
  claimsFamily,
  claimsInputs,
  claimsQuestions,
  resolveClaimsDocuments,
  type ClaimsInput,
  type ClaimsOptions,
  type ClaimsRules,
} from "./decide/families/claims";
import type { DecisionBatchReport } from "./decide/record";
import {
  carryDecisions,
  DecisionCacheMiss,
  replayDecisions,
  runDecisions,
  type RunOptions,
} from "./decide/run";
import type { PageDocument } from "./markdown/document";
import type { Facts } from "./markdown/facts";

export {
  claimsFamily,
  claimsInput,
  claimsInputs,
  resolveClaimsDocuments,
} from "./decide/families/claims";
export type {
  ClaimsInput,
  ClaimsOptions,
  ClaimsRules,
  ClaimsScope,
  ClaimsVerdict,
} from "./decide/families/claims";

export interface ClaimsFinding {
  readonly path: string;
  readonly section: string;
  readonly source: string;
  readonly rule: string;
  readonly probability: number;
}
export interface ClaimsReport {
  readonly version: 1;
  readonly mode: "ask" | "replay";
  readonly pages: number;
  readonly messages: number;
  readonly cached: number;
  readonly asked: number;
  readonly cutoff: number;
  readonly findings: ReadonlyArray<ClaimsFinding>;
}
export class ClaimsFailed extends Data.TaggedError("ClaimsFailed")<{
  readonly message: string;
  readonly findings: ReadonlyArray<ClaimsFinding>;
  readonly report: ClaimsReport;
}> {}

type ClaimsRun = RunOptions<ClaimsInput, ClaimsRules["decisions"]> & {
  readonly rules: ClaimsRules;
  readonly cache: DecisionCache;
};

/**
 * One decision run per rule scope. Each run's inputs list the same sections in the same order.
 * Cutoff affects verdicts alone; committed identity belongs to the decision runner.
 */
export function claimsRuns(
  root: string,
  documents: ReadonlyArray<PageDocument>,
  heads: ReadonlyArray<PageHead>,
  facts: Facts,
  options: ClaimsOptions,
): ReadonlyArray<ClaimsRun> {
  const cutoff = options.cutoff === undefined ? 0.8 : options.cutoff;
  if (!Number.isFinite(cutoff) || cutoff < 0 || cutoff > 1)
    throw new Error("Claims cutoff must be between 0 and 1");
  if (!options.model.trim()) throw new Error("Claims model is required");
  const inputs = claimsInputs(documents, heads, facts, options);
  return claimsQuestions(inputs, facts, options).map(({ rules, inputs }) => ({
    rules,
    family: claimsFamily(rules),
    inputs,
    model: options.model,
    threshold: cutoff,
    cache: {
      directory: resolve(root, ".pagegraph/decisions/claims"),
      policy: "committed",
    },
  }));
}

const ProbabilityAnswers = Schema.Record(
  Schema.String,
  Schema.Struct({ probability: Schema.Finite }),
);
/** `batches` answer `runs` in order. */
function claimsReport(
  runs: ReadonlyArray<ClaimsRun>,
  batches: ReadonlyArray<DecisionBatchReport>,
  documents: ReadonlyArray<PageDocument>,
  heads: ReadonlyArray<PageHead>,
  options: ClaimsOptions,
  mode: ClaimsReport["mode"],
): ClaimsReport {
  const sources = new Map(documents.map((document) => [document.path, document]));
  const ruleOrder = Object.keys(options.rules.decisions);
  const cutoff = runs[0]!.threshold;
  const found: Array<{ readonly index: number; readonly finding: ClaimsFinding }> = [];
  let asked = 0;
  let answered = 0;
  for (const [run, batch] of batches.entries()) {
    for (const record of [...batch.resolved, ...batch.review]) {
      answered += 1;
      if (record.usage !== undefined) asked += 1;
      const index = Number(record.decisionId.slice("claims:".length));
      const input = runs[run]!.inputs[index];
      if (input === undefined) throw new Error(`Unknown claims decision ${record.decisionId}`);
      const answers = Schema.decodeUnknownSync(ProbabilityAnswers)(record.answers);
      for (const [rule, { probability }] of Object.entries(answers)) {
        if (probability < cutoff) continue;
        found.push({
          index,
          finding: {
            path: input.path,
            section: input.section.id,
            source:
              sources.get(input.path)?.sections.find((section) => section.id === input.section.id)
                ?.source ?? input.path,
            rule,
            probability,
          },
        });
      }
    }
  }
  return {
    version: 1,
    mode,
    pages: resolveClaimsDocuments(documents, heads, options.excludeHeads).length,
    messages: documents.reduce((count, document) => count + document.messages.length, 0),
    cached: answered - asked,
    asked,
    cutoff,
    // A section's findings stay together, in the order its rules are declared.
    findings: found
      .toSorted(
        (a, b) =>
          a.index - b.index ||
          ruleOrder.indexOf(a.finding.rule) - ruleOrder.indexOf(b.finding.rule),
      )
      .map(({ finding }) => finding),
  };
}

/**
 * Reuse answers given before a rule declared its scope. Such an answer judged the same section
 * with every fact and all context, which includes everything the scoped question holds. Needs no
 * model. Returns the number of answers copied.
 */
export const carryClaims = Effect.fn("Claims.carry")(function* (
  root: string,
  documents: ReadonlyArray<PageDocument>,
  heads: ReadonlyArray<PageHead>,
  facts: Facts,
  options: ClaimsOptions,
) {
  if (options.scopes === undefined) return 0;
  const runs = claimsRuns(root, documents, heads, facts, options);
  const unscoped = claimsInputs(documents, heads, facts, options);
  const counts = yield* Effect.forEach(runs, (run) =>
    carryDecisions(run, (index) => ({
      decisions: options.rules.decisions,
      input: unscoped[index],
    })),
  );
  return counts.reduce((total, count) => total + count, 0);
});

/** Ask only for absent answers unless refresh is requested, then persist committed answers. */
export const runClaims = Effect.fn("Claims.run")(function* (
  root: string,
  documents: ReadonlyArray<PageDocument>,
  heads: ReadonlyArray<PageHead>,
  facts: Facts,
  options: ClaimsOptions,
  runOptions: { readonly refresh?: boolean } = {},
) {
  if (runOptions.refresh !== true) yield* carryClaims(root, documents, heads, facts, options);
  const runs = claimsRuns(root, documents, heads, facts, options);
  const batches = yield* Effect.forEach(runs, (run) => runDecisions({ ...run, ...runOptions }));
  return claimsReport(runs, batches, documents, heads, options, "ask");
});

/** Offline gates have no model requirement; absent answers and violations fail with author guidance. */
export const replayClaims = Effect.fn("Claims.replay")(function* (
  root: string,
  documents: ReadonlyArray<PageDocument>,
  heads: ReadonlyArray<PageHead>,
  facts: Facts,
  options: ClaimsOptions,
) {
  const runs = claimsRuns(root, documents, heads, facts, options);
  const batches = yield* Effect.forEach(runs, (run) =>
    replayDecisions(run).pipe(
      Effect.catchTag("DecisionCacheInvalid", (error) =>
        Effect.fail(
          new DecisionCacheInvalid({
            file: error.file,
            message: `${error.message} Run pagegraph claims check --refresh and commit the answers.`,
          }),
        ),
      ),
      Effect.catchTag("DecisionCacheMiss", (error) =>
        Effect.fail(
          new DecisionCacheMiss({
            ...error,
            message: `No claims answer for ${error.inputRef} (rules: ${Object.keys(run.rules.decisions).join(", ")}). Run pagegraph claims check and commit the answers.`,
          }),
        ),
      ),
    ),
  );
  const report = claimsReport(runs, batches, documents, heads, options, "replay");
  if (report.findings.length > 0)
    return yield* new ClaimsFailed({
      message:
        report.findings
          .map(
            (finding) =>
              `Claims violation at ${finding.path} › ${finding.section}: ${finding.rule} (${finding.probability.toFixed(2)}).`,
          )
          .join("\n") + "\nRun pagegraph claims check and commit the answers.",
      findings: report.findings,
      report,
    });
  return report;
});
