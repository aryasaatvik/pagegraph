import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import { decisionModelLayer } from "../../decide/provider";

import {
  carryClaims,
  claimsRuns,
  replayClaims,
  runClaims,
  type ClaimsOptions,
  type ClaimsReport,
} from "../../claims";
import { decisionUses } from "../../decide/run";
import { answerUsage, recordUsage, removeAnswers, type AnswerUsage } from "../../decide/usage";
import type { Facts } from "../../markdown/facts";
import type { MarkdownCapture } from "../../markdown/documents";
import { readMarkdownCapture } from "../../markdown/documents";
import type { LoadedSeoGraph } from "../../config";
import { jsonFlag, printJson, printText, SeoCliError } from "../output";
import { cliOperation, devFlag, markdownCapture, markdownSettings } from "./markdown";

/** A report over every page an environment captures, with the state of its committed answers. */
export interface ClaimsCheck extends ClaimsReport {
  readonly answers: {
    readonly environment: string;
    /** False when `claims check` has not recorded the answers this environment uses now. */
    readonly recorded: boolean;
    /** Committed answers that no recorded environment uses. */
    readonly unused: number;
    /** Answers copied from before their rules declared a scope. */
    readonly carried: number;
  };
}

const claimsCheck = (report: ClaimsReport, usage: AnswerUsage, carried: number): ClaimsCheck => ({
  ...report,
  answers: {
    environment: usage.environment,
    recorded: usage.recorded,
    unused: usage.unused.length,
    carried,
  },
});

export function renderClaimsReport({ answers, ...report }: ClaimsCheck): string {
  return [
    `Checked ${report.pages} page(s) · ${report.messages} messages · ${report.cached} cached · ${report.asked} asked`,
    ...report.findings.map(
      (finding) =>
        `${finding.path} › ${finding.section} · ${finding.rule} ${finding.probability.toFixed(2)} · ${finding.source}`,
    ),
    `${report.findings.length} violation(s) at or above ${report.cutoff}.`,
    ...(answers.carried === 0
      ? []
      : [`Reused ${answers.carried} answer(s) given before their rules declared a scope.`]),
    ...(answers.recorded
      ? []
      : [
          `The answers ${answers.environment} uses are not recorded; run pagegraph claims check and commit the result.`,
        ]),
    ...(answers.unused === 0
      ? []
      : [`${answers.unused} committed answer(s) are unused; pagegraph claims prune removes them.`]),
  ].join("\n");
}

/** The committed answers of one environment, from everything it captures. */
const claimsAnswers = (
  settings: { readonly root: string; readonly facts: Facts; readonly environment: string },
  capture: MarkdownCapture,
  claims: ClaimsOptions,
) =>
  Effect.try({
    try: () => {
      const runs = claimsRuns(
        settings.root,
        capture.documents,
        capture.heads,
        settings.facts,
        claims,
      );
      return {
        cache: runs[0]!.cache,
        environment: claims.environment?.trim() || settings.environment,
        uses: runs.flatMap((run) => decisionUses(run)),
      };
    },
    catch: (cause) =>
      new SeoCliError({ message: cause instanceof Error ? cause.message : String(cause) }),
  });

/** Replay only the settings supplied by the graph's loader; standalone graphs have no claims. */
export const replayConfiguredClaims = Effect.fn("CLI.replayConfiguredClaims")(function* (
  loaded: LoadedSeoGraph,
) {
  const settings = loaded.pagegraph;
  const claims = settings?.options.claims;
  if (settings === undefined || claims === undefined) return undefined;
  const { root, options, facts } = settings;
  const markdown = options.markdown;
  if (markdown === undefined)
    return yield* new SeoCliError({
      message: "Claims require markdown capture in pagegraph() in the Vite config.",
    });
  const capture = yield* cliOperation(() => readMarkdownCapture(root, markdown.origin));
  return yield* Effect.gen(function* () {
    const { cache, environment, uses } = yield* claimsAnswers(settings, capture, claims);
    const report = yield* replayClaims(root, capture.documents, capture.heads, facts, claims).pipe(
      Effect.catchTag("ClaimsFailed", (error) => Effect.succeed(error.report)),
    );
    return claimsCheck(report, yield* answerUsage(cache, environment, uses), 0);
  }).pipe(Effect.mapError((error) => new SeoCliError({ message: error.message })));
});

/** Claims settings and the capture for the environment a command names. */
const claimsSettings = Effect.fn("CLI.claimsSettings")(function* (dev: Option.Option<string>) {
  const settings = yield* markdownSettings(dev);
  const claims = settings.options.claims;
  if (claims === undefined)
    return yield* new SeoCliError({
      message: "Claims are not configured in pagegraph() in the Vite config.",
    });
  const capture = yield* markdownCapture(settings.root, settings.markdown.origin, dev);
  return { ...settings, claims, capture, ...(yield* claimsAnswers(settings, capture, claims)) };
});

const checkCommand = Command.make("check", {
  refresh: Flag.Boolean("refresh").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Ask again and replace every committed answer"),
  ),
  dev: devFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Check authored claims; ask the configured model only for cache misses"),
  Command.withHandler(
    Effect.fnUntraced(function* ({ refresh, dev, json }) {
      const { root, facts, openrouter, claims, capture, cache, environment, uses } =
        yield* claimsSettings(dev);
      const carried = refresh
        ? 0
        : yield* carryClaims(root, capture.documents, capture.heads, facts, claims);
      const ask = Effect.suspend(() => {
        const layer = decisionModelLayer(claims.model, openrouter);
        return runClaims(root, capture.documents, capture.heads, facts, claims, { refresh }).pipe(
          Effect.provide(layer),
        );
      });
      const answered = yield* (
        refresh
          ? ask
          : replayClaims(root, capture.documents, capture.heads, facts, claims).pipe(
              Effect.catchTag("ClaimsFailed", (error) => Effect.succeed(error.report)),
              Effect.catchTag("DecisionCacheMiss", () => ask),
            )
      ).pipe(Effect.mapError((error) => new SeoCliError({ message: String(error) })));
      // Every page was answered, so this run can speak for the whole environment.
      yield* recordUsage(cache, environment, uses);
      const usage = yield* answerUsage(cache, environment, uses).pipe(
        Effect.mapError((error) => new SeoCliError({ message: error.message })),
      );
      const report = claimsCheck(answered, usage, carried);
      yield* json ? printJson(report) : printText(renderClaimsReport(report));
      if (report.findings.length > 0)
        return yield* new SeoCliError({
          message: `${report.findings.length} claims violation(s); see the report above. Run pagegraph claims check after correcting the claims.`,
        });
    }),
  ),
);

const pruneCommand = Command.make("prune", {
  environment: Flag.String("environment").pipe(
    Flag.withDescription(
      "An environment whose answers must be kept, such as build-production (repeatable; name all of them)",
    ),
    Flag.between(0, 128),
  ),
  dev: devFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Delete committed answers that no recorded environment uses"),
  Command.withHandler(
    Effect.fnUntraced(function* ({ environment: named, dev, json }) {
      const { cache, environment, uses } = yield* claimsSettings(dev);
      const usage = yield* answerUsage(cache, environment, uses).pipe(
        Effect.mapError((error) => new SeoCliError({ message: error.message })),
      );
      if (!usage.recorded)
        return yield* new SeoCliError({
          message: `The answers ${environment} uses are not recorded. Run pagegraph claims check before pruning.`,
        });
      // An environment without a record is invisible here, so the author states the full list.
      if (named.length === 0)
        return yield* new SeoCliError({
          message: `${usage.unused.length} committed answer(s) are unused by ${usage.environments.join(", ")}. If other environments check claims, run pagegraph claims check in each first. Then name every environment: pagegraph claims prune ${usage.environments.map((name) => `--environment ${name}`).join(" ")}`,
        });
      const missing = named.filter((name) => !usage.environments.includes(name));
      if (missing.length > 0)
        return yield* new SeoCliError({
          message: `No recorded answers for ${missing.join(", ")}. Run pagegraph claims check in each environment before pruning.`,
        });
      yield* removeAnswers(cache, usage.unused);
      yield* json
        ? printJson({ removed: usage.unused.length, environments: usage.environments })
        : printText(
            `Removed ${usage.unused.length} unused answer(s). Kept the answers of ${usage.environments.join(", ")}.`,
          );
    }),
  ),
);

export const claimsCommandGroup = Command.make("claims").pipe(
  Command.withDescription("Validate authored claims with committed decision answers"),
  Command.withSubcommands([checkCommand, pruneCommand]),
);
