import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { globToRegExp } from "../../core/checks";
import { replaceFile } from "../../decide/cache";
import { answerUsage, removeAnswers } from "../../decide/usage";
import { apiKey } from "../../decide/provider";
import {
  encodeLocale,
  isReviewed,
  localeGaps,
  pruneLocale,
  type LocaleFile,
} from "../../languages/locale-file";
import { translationProblem } from "../../languages/message";
import { contentHash } from "../../markdown/hash";
import {
  languagePages,
  resolveLanguages,
  type LanguageOptions,
} from "../../tanstack-start/languages/config";
import { localePath, readLocale } from "../../tanstack-start/languages/translations";
import { countWords, planTranslations, type PendingMessage } from "../../translate/plan";
import { checkMeaning, meaningAnswersInUse } from "../../translate/meaning";
import { translationInstructions, translationPrompt } from "../../translate/prompt";
import { runTranslations, type RejectedMessage } from "../../translate/run";
import { estimateTokens, Ledger, type Usage } from "../../translate/spend";
import { acquireLoadedGraph, loadSeoConfigOptional } from "../load-config";
import { jsonFlag, printJson, printText, SeoCliError } from "../output";
import { cliOperation, findViteRoot } from "./markdown";

const DEFAULT_MODEL = "anthropic/claude-sonnet-5.6";

const languageFlag = Flag.String("language").pipe(
  Flag.withDescription("Only this language, such as es (repeatable; default: every language)"),
  Flag.between(0, 128),
);
const pageFlag = Flag.String("page").pipe(
  Flag.withDescription(
    'Only pages matching this English path or glob, such as "/tools/*" (repeatable)',
  ),
  Flag.between(0, 128),
);

interface Target {
  readonly language: string;
  readonly options: LanguageOptions;
  readonly file: string;
  readonly pages: ReadonlyArray<string>;
  readonly locale: LocaleFile;
}

const loadApp = Effect.gen(function* () {
  const config = yield* loadSeoConfigOptional;
  const root = config === undefined ? findViteRoot() : undefined;
  if (config === undefined && root === undefined)
    return yield* new SeoCliError({
      message: "No Vite config found; configure pagegraph() in the app's Vite config.",
    });
  const loaded = yield* Effect.scoped(
    acquireLoadedGraph(
      config ?? {
        loadGraph: async (environment) => {
          // Vite is the app's dependency: load it only for commands that evaluate the app.
          const { tanstackStartGraph } = await import("../../tanstack-start/load");
          return tanstackStartGraph({ root: root ?? process.cwd() })(environment);
        },
      },
    ),
  );
  return { loaded, openrouter: config?.openrouter };
});

/** The app, and the languages and pages the flags select. */
const loadTargets = Effect.fn("CLI.translateTargets")(function* (flags: {
  readonly language: ReadonlyArray<string>;
  readonly page: ReadonlyArray<string>;
}) {
  const { loaded, openrouter } = yield* loadApp;
  const app = loaded.pagegraph;
  const languages = resolveLanguages(app?.options.languages);
  if (app === undefined || languages === undefined)
    return yield* new SeoCliError({
      message: "No languages are configured in pagegraph() in the Vite config.",
    });
  const { defaultLanguage, translated } = languages;
  const unknown = flags.language.find((language) => !translated.has(language));
  if (unknown !== undefined)
    return yield* new SeoCliError({
      message: `"${unknown}" is not a translated language; use ${[...translated.keys()].join(", ")}.`,
    });
  const targets: Array<Target> = [];
  for (const [language, options] of translated) {
    if (flags.language.length > 0 && !flags.language.includes(language)) continue;
    targets.push(
      yield* cliOperation(async () => ({
        language,
        options,
        file: localePath(language),
        pages: languagePages(loaded.graph, language, options).filter(
          (path) =>
            flags.page.length === 0 || flags.page.some((glob) => globToRegExp(glob).test(path)),
        ),
        locale: await readLocale(app.root, language),
      })),
    );
  }
  const unmatched = flags.page.find((glob) =>
    targets.every(({ pages }) => !pages.some((path) => globToRegExp(glob).test(path))),
  );
  if (unmatched !== undefined)
    return yield* new SeoCliError({
      message: `--page "${unmatched}" matches no translated page. Use the English path, such as /pricing.`,
    });
  return {
    root: app.root,
    graph: loaded.graph,
    facts: app.facts,
    defaultLanguage,
    targets,
    openrouter,
  };
});

/** Pages no build has recorded copy for. */
const unrecordedPages = ({ locale, pages }: Target): ReadonlyArray<string> => {
  const recorded = new Set(Object.values(locale.messages).flatMap((message) => message.pages));
  return pages.filter((page) => !recorded.has(page));
};

/** Change the file as it is now, so an edit made during a long run is kept. */
const updateFile = (
  root: string,
  language: string,
  change: (locale: LocaleFile) => LocaleFile,
): Effect.Effect<void, SeoCliError> =>
  cliOperation(async () =>
    replaceFile(
      resolve(root, localePath(language)),
      encodeLocale(change(await readLocale(root, language))),
    ),
  );

const saveTranslations = (
  locale: LocaleFile,
  messages: ReadonlyArray<PendingMessage>,
  translations: ReadonlyMap<string, string>,
): LocaleFile => ({
  ...locale,
  messages: {
    ...locale.messages,
    ...Object.fromEntries(
      messages.flatMap(({ id, current }) => {
        const message = locale.messages[id];
        const translation = translations.get(id);
        return message === undefined ||
          translation === undefined ||
          message.translation !== current ||
          isReviewed(message)
          ? []
          : [[id, { ...message, translation, reviewed: "" }]];
      }),
    ),
  },
});

const Replacement = Schema.fromJsonString(
  Schema.Struct({ instructions: Schema.String, done: Schema.Record(Schema.String, Schema.String) }),
);

/**
 * What an unfinished `--replace-unreviewed` already replaced. A replaced translation looks like any
 * other unreviewed one, so without this a second run would pay for it again.
 */
class ReplacementProgress {
  readonly #file: string;
  readonly #instructions: string;
  readonly #done: Record<string, string>;

  constructor(root: string, language: string, instructions: string) {
    this.#file = resolve(root, `node_modules/.cache/pagegraph/translate-${language}.json`);
    this.#instructions = contentHash(instructions);
    let saved: typeof Replacement.Type | undefined;
    try {
      saved = Schema.decodeUnknownSync(Replacement)(readFileSync(this.#file, "utf8"));
    } catch {
      // No unfinished run, or one this version cannot read: replace everything.
    }
    this.#done = saved?.instructions === this.#instructions ? { ...saved.done } : {};
  }

  has(id: string, translation: string): boolean {
    return this.#done[id] === translation;
  }

  add(translations: ReadonlyMap<string, string>): void {
    Object.assign(this.#done, Object.fromEntries(translations));
    this.#write();
  }

  /** Forget the messages of a completed run. An unfinished one on other pages keeps its own. */
  finish(ids: ReadonlyArray<string>): void {
    for (const id of ids) delete this.#done[id];
    if (Object.keys(this.#done).length === 0) rmSync(this.#file, { force: true });
    else this.#write();
  }

  #write(): void {
    replaceFile(this.#file, JSON.stringify({ instructions: this.#instructions, done: this.#done }));
  }
}

const dollars = (amount: number): string =>
  `$${amount > 0 && amount < 0.01 ? amount.toFixed(4) : amount.toFixed(2)}`;
const count = new Intl.NumberFormat("en-US");

interface LanguageResult {
  readonly language: string;
  readonly file: string;
  readonly translated: number;
  /** Copied from an earlier wording because only a link or tag changed. */
  readonly reused: number;
  readonly rejected: ReadonlyArray<RejectedMessage>;
  /** Messages on the selected pages that still show English. */
  readonly untranslated: number;
  readonly unreviewed: number;
}

const renderUsage = ({ calls, inputTokens, outputTokens, cost, unreported }: Usage): string =>
  `${calls} call(s) · ${count.format(inputTokens)} tokens in · ${count.format(outputTokens)} out · ${dollars(cost)}${
    unreported === 0 ? "" : ` (${unreported} call(s) without a reported cost)`
  }`;

const renderResult = (result: LanguageResult): string =>
  [
    `${result.language}: ${result.translated} translated · ${result.reused} reused · ${result.rejected.length} rejected · ${result.untranslated} still in English · ${result.unreviewed} to review`,
    ...result.rejected.map(
      ({ page, source, problem }) => `  ✗ ${JSON.stringify(source)} (${page}): ${problem}`,
    ),
  ].join("\n");

/** The spending limit, once it is a usable amount. */
const costLimit = (
  maxCost: Option.Option<number>,
): Effect.Effect<number | undefined, SeoCliError> => {
  const limit = Option.getOrUndefined(maxCost);
  return limit !== undefined && !(limit > 0)
    ? Effect.fail(new SeoCliError({ message: "--max-cost must be a positive number of dollars." }))
    : Effect.succeed(limit);
};

const translate = Effect.fn("CLI.translate")(function* (flags: {
  readonly language: ReadonlyArray<string>;
  readonly page: ReadonlyArray<string>;
  readonly model: Option.Option<string>;
  readonly replaceUnreviewed: boolean;
  readonly maxCost: Option.Option<number>;
  readonly dryRun: boolean;
  readonly json: boolean;
}) {
  const limit = yield* costLimit(flags.maxCost);
  const { root, graph, facts, defaultLanguage, targets, openrouter } = yield* loadTargets(flags);

  for (const target of targets) {
    const unrecorded = unrecordedPages(target);
    if (unrecorded.length > 0)
      yield* Effect.logWarning(
        `${target.file} has no copy for ${unrecorded.join(", ")}. Build the app to record it.`,
      );
  }

  const jobs = targets.map((target) => {
    const model = Option.getOrElse(
      flags.model,
      () => target.options.translate?.model ?? DEFAULT_MODEL,
    );
    const system = translationInstructions(
      defaultLanguage,
      target.language,
      target.options.translate,
    );
    const progress = new ReplacementProgress(root, target.language, `${model}\n${system}`);
    const plan = planTranslations({
      graph,
      facts,
      locale: target.locale,
      pages: target.pages,
      replaceable: (id, translation) => flags.replaceUnreviewed && !progress.has(id, translation),
    });
    return { target, model, system, progress, plan };
  });

  // The provider client is large, so only a run that has something to ask loads it.
  const provider = jobs.some(({ plan }) => plan.batches.length > 0)
    ? yield* Effect.promise(() => import("../../translate/provider"))
    : undefined;
  const models = yield* (
    provider
      ?.fetchModels("text")
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning(`Could not read OpenRouter's model list: ${error.message}`).pipe(
            Effect.as(undefined),
          ),
        ),
      ) ?? Effect.succeed(undefined)
  );
  const unlisted = jobs.find(
    ({ model, plan }) => plan.batches.length > 0 && models?.has(model) === false,
  );
  if (unlisted !== undefined)
    return yield* new SeoCliError({ message: `OpenRouter has no model "${unlisted.model}".` });

  if (flags.dryRun) {
    const languages = jobs.map(({ target, model, system, plan }) => {
      const messages = plan.batches.flatMap((batch) => batch.messages);
      const tokens = estimateTokens(
        plan.batches.map((batch) => translationPrompt(system, batch)),
        messages.reduce((total, { source }) => total + source.length, 0),
      );
      const price = models?.get(model)?.price;
      return {
        language: target.language,
        model,
        messages: messages.length,
        revisions: messages.filter(({ previous }) => previous !== undefined).length,
        reused: plan.reused.length,
        words: messages.reduce((total, { source }) => total + countWords(source), 0),
        calls: plan.batches.length,
        ...tokens,
        estimatedCost:
          plan.batches.length === 0
            ? 0
            : price === undefined
              ? null
              : tokens.inputTokens * price.input + tokens.outputTokens * price.output,
      };
    });
    const costs = languages.map(({ estimatedCost }) => estimatedCost);
    const total = costs.includes(null)
      ? null
      : costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
    return yield* flags.json
      ? printJson({ dryRun: true, estimatedCost: total, languages })
      : printText(
          [
            ...languages.map(
              (entry) =>
                `${entry.language}: ${entry.messages} message(s) · ${count.format(entry.words)} words · ${entry.revisions} changed · ${entry.reused} reusable · ${entry.model}`,
            ),
            `Estimated cost: ${total === null ? "unknown; no price is listed" : dollars(total)}. Nothing was sent or written.`,
          ].join("\n"),
        );
  }

  const key = yield* apiKey("OPENROUTER_API_KEY").pipe(Effect.orDie);
  if (provider !== undefined && Option.isNone(key))
    return yield* new SeoCliError({
      message: "Set OPENROUTER_API_KEY to translate, or use --dry-run to see the cost.",
    });
  const unpriced = jobs.find(
    ({ model, plan }) => plan.batches.length > 0 && models?.get(model)?.price === undefined,
  );
  if (limit !== undefined && unpriced !== undefined)
    return yield* new SeoCliError({
      message: `--max-cost needs the price of "${unpriced.model}", which OpenRouter's model list did not give.`,
    });

  const ledger = new Ledger(limit);
  const results: Array<LanguageResult & { readonly model: string }> = [];
  let stopped: string | undefined;
  for (const { target, model, system, progress, plan } of jobs) {
    const { language, file, pages } = target;
    const save = (
      messages: ReadonlyArray<PendingMessage>,
      translations: ReadonlyMap<string, string>,
    ) =>
      updateFile(root, language, (locale) => saveTranslations(locale, messages, translations)).pipe(
        Effect.tap(() =>
          flags.replaceUnreviewed ? Effect.sync(() => progress.add(translations)) : Effect.void,
        ),
        Effect.tap(() => Effect.logInfo(`${language}: saved ${translations.size} translation(s)`)),
      );
    if (plan.reused.length > 0)
      yield* save(
        plan.reused,
        new Map(plan.reused.map(({ id, previous }) => [id, previous.translation])),
      );
    const info = models?.get(model) ?? { id: model, price: undefined, parameters: [] };
    const run =
      stopped !== undefined || provider === undefined || Option.isNone(key)
        ? { translated: 0, rejected: [] }
        : yield* runTranslations({
            language,
            batches: plan.batches,
            system,
            price: info.price,
            ledger,
            save,
            ask: provider.openRouterTranslator({
              model: info,
              apiKey: key.value,
              attribution: openrouter,
            }),
          });
    if ("stopped" in run) stopped ??= run.stopped;
    const after = yield* cliOperation(() => readLocale(root, language));
    if (flags.replaceUnreviewed && stopped === undefined && run.rejected.length === 0)
      progress.finish(
        Object.entries(after.messages).flatMap(([id, message]) =>
          message.pages.some((page) => pages.includes(page)) ? [id] : [],
        ),
      );
    const gaps = localeGaps(after).filter((gap) => gap.pages.some((page) => pages.includes(page)));
    const unreviewed = gaps.filter(({ reason }) => reason === "unreviewed").length;
    results.push({
      language,
      model,
      file,
      translated: run.translated,
      reused: plan.reused.length,
      rejected: run.rejected,
      untranslated: gaps.length - unreviewed,
      unreviewed,
    });
  }

  yield* flags.json
    ? printJson({
        dryRun: false,
        usage: ledger.usage,
        stopped: stopped ?? null,
        languages: results,
      })
    : printText(
        [
          ...results.map(renderResult),
          renderUsage(ledger.usage),
          ...(results.some(({ unreviewed }) => unreviewed > 0)
            ? ["Review them with pagegraph translate review."]
            : []),
        ].join("\n"),
      );
  if (stopped !== undefined)
    return yield* new SeoCliError({
      message: `Stopped early: ${stopped} Finished translations are saved; run the command again to continue.`,
    });
  const rejected = results.reduce((sum, result) => sum + result.rejected.length, 0);
  if (rejected > 0)
    return yield* new SeoCliError({
      message: `${rejected} message(s) could not be translated; see the report above. Run again, or translate them in the file.`,
    });
});

interface ReviewItem {
  readonly language: string;
  readonly id: string;
  readonly pages: ReadonlyArray<string>;
  readonly source: string;
  readonly translation: string;
  /** The text approved before the translation changed. */
  readonly approved?: string;
}

/** Usable translations no one has approved, on the pages of `targets`. */
const reviewItems = (targets: ReadonlyArray<Target>): ReadonlyArray<ReviewItem> =>
  targets.flatMap(({ language, locale, pages }) =>
    Object.entries(locale.messages).flatMap(([id, message]): ReadonlyArray<ReviewItem> => {
      const { source, translation, reviewed } = message;
      const shown = message.pages.filter((page) => pages.includes(page));
      if (shown.length === 0 || translation === "" || isReviewed(message)) return [];
      if (translationProblem(source, translation) !== undefined) return [];
      const approved = reviewed === "" ? {} : { approved: reviewed };
      return [{ language, id, pages: shown, source, translation, ...approved }];
    }),
  );

/** Names exactly the texts a listing showed, so approving cannot cover one that changed since. */
const reviewCode = (items: ReadonlyArray<ReviewItem>): string =>
  contentHash(items.map(({ language, id, translation }) => [language, id, translation])).slice(
    0,
    10,
  );

const reviewCommand = Command.make("review", {
  language: languageFlag,
  page: pageFlag,
  approve: Flag.String("approve").pipe(
    Flag.withDescription("Approve what the last listing showed, by the code it printed"),
    Flag.optional,
  ),
  meaning: Flag.Boolean("meaning").pipe(
    Flag.withDescription("Ask a model which translations may not mean what the English says"),
    Flag.withDefault(false),
  ),
  maxCost: Flag.Finite("max-cost").pipe(
    Flag.withDescription("With --meaning, stop before a question could pass this many US dollars"),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("List translations to review beside their English, and approve them"),
  Command.withExamples([
    { command: "pagegraph translate review --page /pricing", description: "Read one page's copy" },
    {
      command: "pagegraph translate review --page /pricing --approve 3f9c02ab71",
      description: "Approve exactly what that listing showed",
    },
  ]),
  Command.withHandler(
    Effect.fnUntraced(function* (flags) {
      const limit = yield* costLimit(flags.maxCost);
      if (limit !== undefined && (!flags.meaning || Option.isSome(flags.approve)))
        return yield* new SeoCliError({
          message: "--max-cost limits what --meaning asks. Add --meaning, without --approve.",
        });
      const { root, targets, openrouter } = yield* loadTargets(flags);
      const items = reviewItems(targets);
      const code = reviewCode(items);
      if (Option.isNone(flags.approve)) {
        const checked = flags.meaning
          ? yield* checkMeaning(root, items, { openrouter, limit }).pipe(
              Effect.mapError((error) => new SeoCliError({ message: error.message })),
            )
          : undefined;
        const meaning = checked?.differences;
        const listed = items.map((item, index) =>
          meaning === undefined ? item : { ...item, meaning: meaning[index] ?? {} },
        );
        const changed = meaning?.filter((entry) => Object.keys(entry).length > 0).length;
        return yield* flags.json
          ? printJson({
              code: items.length === 0 ? null : code,
              ...(checked === undefined ? {} : { usage: checked.usage }),
              translations: listed,
            })
          : printText(
              items.length === 0
                ? "Nothing to review."
                : [
                    ...listed.map((item) =>
                      [
                        `${item.language} ${item.pages.join(", ")}`,
                        `  ${item.source}`,
                        `  ${item.translation}`,
                        ...(item.approved === undefined ? [] : [`  approved: ${item.approved}`]),
                        ...("meaning" in item
                          ? Object.entries(item.meaning).map(
                              ([difference, probability]) =>
                                `  may differ in ${difference}: ${probability.toFixed(2)}`,
                            )
                          : []),
                      ].join("\n"),
                    ),
                    ...(changed === undefined
                      ? []
                      : [`${changed} may not mean what the English says. Read the rest too.`]),
                    ...(checked === undefined || checked.usage.calls === 0
                      ? []
                      : [
                          `${renderUsage(checked.usage)}\nCommit .pagegraph/decisions/meaning so no one pays for these answers again.`,
                        ]),
                    `${items.length} translation(s). To approve all of them, run this again with --approve ${code}. To approve one, copy its translation into reviewed in the language file.`,
                  ].join("\n\n"),
            );
      }
      if (flags.approve.value !== code)
        return yield* new SeoCliError({
          message:
            items.length === 0
              ? "Nothing to review."
              : "These translations are not the ones that code was printed for. List them again with the same flags.",
        });
      for (const { language } of targets) {
        const approved = new Map(
          items
            .filter((item) => item.language === language)
            .map(({ id, translation }) => [id, translation]),
        );
        if (approved.size === 0) continue;
        yield* updateFile(root, language, (locale) => ({
          ...locale,
          messages: Object.fromEntries(
            Object.entries(locale.messages).map(([id, message]) => {
              const reviewed = approved.get(id);
              return [id, reviewed === undefined ? message : { ...message, reviewed }];
            }),
          ),
        }));
      }
      yield* flags.json
        ? printJson({ approved: items.length })
        : printText(`Approved ${items.length} translation(s). Commit the language files.`);
    }),
  ),
);

const pruneCommand = Command.make("prune", {
  language: languageFlag,
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription("List what would be removed"),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Remove translations and meaning answers nothing uses any more"),
  Command.withHandler(
    Effect.fnUntraced(function* ({ language: only, dryRun, json }) {
      const { root, targets } = yield* loadTargets({ language: only, page: [] });
      // A page the file does not know means its page lists are out of date.
      for (const target of targets) {
        const unrecorded = unrecordedPages(target);
        if (unrecorded.length > 0)
          return yield* new SeoCliError({
            message: `${target.file} has no copy for ${unrecorded.join(", ")}. Build the app first, so translations still in use are not removed.`,
          });
      }
      const results = targets.map(({ language, locale }) => ({
        language,
        ...pruneLocale(locale),
      }));
      // An answer does not say its language, so one language's run cannot tell which are unused.
      const { cache, uses } = meaningAnswersInUse(root, reviewItems(targets));
      const answers =
        only.length > 0
          ? []
          : (yield* answerUsage(cache, "review", uses).pipe(
              Effect.mapError((error) => new SeoCliError({ message: error.message })),
            )).unused;
      if (!dryRun) {
        for (const { language, removed } of results)
          if (removed.length > 0)
            yield* updateFile(root, language, (locale) => pruneLocale(locale).locale);
        yield* removeAnswers(cache, answers);
      }
      const verb = dryRun ? "Would remove" : "Removed";
      yield* json
        ? printJson({
            dryRun,
            answers: answers.length,
            languages: results.map(({ language, removed, kept }) => ({
              language,
              removed: removed.map(({ source, translation }) => ({ source, translation })),
              kept,
            })),
          })
        : printText(
            [
              ...results.flatMap(({ language, removed, kept }) => [
                `${language}: ${verb} ${removed.length} unused message(s).${kept === 0 ? "" : ` Kept ${kept} that changed English still needs; run pagegraph translate first.`}`,
                ...removed.map(({ source }) => `  ${JSON.stringify(source)}`),
              ]),
              ...(answers.length === 0
                ? []
                : [`${verb} ${answers.length} unused meaning answer(s).`]),
            ].join("\n"),
          );
    }),
  ),
);

export const translateCommand = Command.make("translate", {
  language: languageFlag,
  page: pageFlag,
  model: Flag.String("model").pipe(
    Flag.withDescription(`OpenRouter model id (default: ${DEFAULT_MODEL})`),
    Flag.optional,
  ),
  replaceUnreviewed: Flag.Boolean("replace-unreviewed").pipe(
    Flag.withDescription("Also translate again what no one has reviewed"),
    Flag.withDefault(false),
  ),
  maxCost: Flag.Finite("max-cost").pipe(
    Flag.withDescription("Stop before a call that could take the total past this many US dollars"),
    Flag.optional,
  ),
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription("Print messages, words and estimated cost; needs no key"),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Translate missing and changed copy with a model, for review"),
  Command.withExamples([
    { command: "pagegraph translate --dry-run", description: "See what it would cost" },
    {
      command: "pagegraph translate --language es --page /pricing --max-cost 0.50",
      description: "Translate one page, spending at most 50 cents",
    },
  ]),
  Command.withHandler(translate),
  Command.withSubcommands([reviewCommand, pruneCommand]),
);
