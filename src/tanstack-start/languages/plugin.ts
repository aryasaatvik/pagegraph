/** Compile the committed language files into one small module per translated page. */

import { mkdir, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import * as Schema from "effect/Schema";
import type { Logger, Plugin } from "vite";

import type { SeoGraph } from "../../core/graph";
import { pageVersions } from "../../core/languages";
import {
  encodeLocale,
  localeGaps,
  messageKey,
  pageMessages,
  updateLocale,
  type LocaleGap,
  type PageCopy,
} from "../../languages/locale-file";
import { formatMessage } from "../../languages/format";
import { messageId, messageSource, templateTree, type MessageNode } from "../../languages/message";
import { twinPath } from "../../markdown/twin";
import { languagePages, type Languages } from "./config";
import { COPY_CAPTURE_PATH } from "./copy-path";
import { declaredText, localePath, readLocale } from "./translations";

const VIRTUAL = /^\0?virtual:pagegraph\/(?:browser-)?languages(?:\/|$)/;
const LANGUAGES_ID = "virtual:pagegraph/languages";
const BROWSER_LANGUAGES_ID = "virtual:pagegraph/browser-languages";

const isReadOnly = (cause: unknown): boolean =>
  cause instanceof Error &&
  "code" in cause &&
  (cause.code === "EROFS" || cause.code === "EACCES" || cause.code === "EPERM");

const CopyCapture = Schema.fromJsonString(
  Schema.Struct({
    pages: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        messages: Schema.Array(Schema.Struct({ id: Schema.String, source: Schema.String })),
        problems: Schema.Array(Schema.String),
      }),
    ),
  }),
);

/** The Open Graph locale of a language, in its most likely territory: `es` is `es_ES`. */
export function openGraphLocale(tag: string): string {
  const { language, region } = new Intl.Locale(tag).maximize();
  // Open Graph names Latin America by letters, where BCP 47 uses its UN number.
  return region === undefined ? language : `${language}_${region === "419" ? "LA" : region}`;
}

/** The page's copy plus its llms.txt title and description, which its own head may word otherwise. */
const withListing = (page: PageCopy, graph: SeoGraph): PageCopy => {
  const node = graph.nodes.get(page.path);
  if (node?.markdown !== "rendered") return page;
  const trees: Array<ReadonlyArray<MessageNode>> = [];
  const declared = node.policy.head;
  if (typeof declared === "function")
    declared((template, values) => {
      trees.push(templateTree(template));
      return formatMessage(template, "en", values);
    });
  else {
    const { title, description } = declaredText(node);
    for (const text of [title, description])
      if (text !== undefined && text.trim() !== "") trees.push([text]);
  }
  const messages = new Map(page.messages.map((message) => [message.id, message]));
  for (const tree of trees) {
    const id = messageId(tree);
    if (!messages.has(id)) messages.set(id, { id, source: messageSource(tree) });
  }
  return { ...page, messages: [...messages.values()] };
};

const describeGap = ({ source, pages, problem }: LocaleGap): string =>
  `  ${JSON.stringify(source)} (${pages.join(", ")}): ${problem}`;

export interface LanguagesPluginOptions {
  readonly languages: Languages | undefined;
  readonly graphEnvironment: string;
  /** The graph of the running build or dev server. */
  readonly graph: (environment: string) => Promise<SeoGraph>;
}

export function languagesPlugin({ languages, graph, graphEnvironment }: LanguagesPluginOptions) {
  let root = process.cwd();
  let clientOutDir = resolve(root, "dist/client");
  let serving = false;
  let logger: Logger | undefined;

  /** What a request needs to know about live pages, by default-language path. */
  const publishedPages = async (environment: string) => {
    const drafts = [...(languages?.translated ?? [])].flatMap(([name, { status }]) =>
      status === "draft" ? [name] : [],
    );
    const siteGraph = languages === undefined ? undefined : await graph(environment);
    const live = (siteGraph?.languages?.translations ?? []).filter(
      ({ status }) => status === "live",
    );
    const versions = [...new Set(live.map(({ source }) => source))].flatMap((source) => {
      const pages = siteGraph === undefined ? [] : pageVersions(siteGraph, source);
      return pages.length === 0
        ? []
        : [
            [
              source,
              Object.fromEntries(
                pages.map(({ language }) => [language, openGraphLocale(language)]),
              ),
            ],
          ];
    });
    return {
      drafts,
      alternates: Object.fromEntries(versions),
      twins: live
        .filter(({ source }) => siteGraph?.nodes.get(source)?.markdown === "rendered")
        .map(({ path }) => twinPath(path)),
    };
  };

  const moduleSource = async (id: string, environment: string, watch: (file: string) => void) => {
    const names = [...(languages?.translated.keys() ?? [])];
    if (id === LANGUAGES_ID) {
      // The server binds a router synchronously, so it holds every language's page list.
      const maps = names.map((name, index) => `import l${index} from "${LANGUAGES_ID}/${name}";`);
      const entries = names.map((name, index) => `${JSON.stringify(name)}: l${index}`);
      const exports = {
        defaultLanguage: languages?.defaultLanguage ?? "en",
        ...(await publishedPages(environment)),
      };
      return [
        ...maps,
        `export const languages = { ${entries.join(", ")} };`,
        ...Object.entries(exports).map(
          ([name, value]) => `export const ${name} = ${JSON.stringify(value)};`,
        ),
        "",
      ].join("\n");
    }
    if (id === BROWSER_LANGUAGES_ID) {
      const entries = names.map(
        (name) => `${JSON.stringify(name)}: () => import("${LANGUAGES_ID}/${name}")`,
      );
      return `export const languages = { ${entries.join(", ")} };\n`;
    }
    const [language = "", encoded] = id.slice(LANGUAGES_ID.length + 1).split("/");
    const options = languages?.translated.get(language);
    if (options === undefined) throw new Error(`Unknown language module ${id}`);
    if (encoded === undefined) {
      const pages = languagePages(await graph(environment), language, options);
      const { messages } = await readLocale(root, language);
      if (!serving && environment !== "client" && Object.keys(messages).length === 0)
        logger?.warn(
          `[pagegraph] ${localePath(language)} has no messages yet. Prerendering records them; pass graph.prerenderPages to tanstackStart({ pages }).`,
        );
      const entries = pages.map(
        (path) =>
          `  ${JSON.stringify(path)}: () => import(${JSON.stringify(`${LANGUAGES_ID}/${language}/${encodeURIComponent(path)}`)}),`,
      );
      return `export default {\n${entries.join("\n")}\n};\n`;
    }
    watch(resolve(root, localePath(language)));
    const locale = await readLocale(root, language);
    // The build records which pages use a message. Until it has, dev serves the whole language.
    const messages = pageMessages(locale, serving ? undefined : decodeURIComponent(encoded));
    return `export default ${JSON.stringify(messages)};\n`;
  };

  const plugin: Plugin = {
    name: "pagegraph:languages",
    sharedDuringBuild: true,
    config: () => ({
      define: {
        "import.meta.env.PAGEGRAPH_LANGUAGE": JSON.stringify(languages?.defaultLanguage ?? false),
      },
    }),
    configResolved(resolved) {
      root = resolved.root;
      clientOutDir = resolve(root, resolved.environments.client?.build.outDir ?? "dist/client");
      serving = resolved.command === "serve";
      logger = resolved.logger;
    },
    resolveId: { filter: { id: VIRTUAL }, handler: (id) => (id.startsWith("\0") ? id : `\0${id}`) },
    load: {
      filter: { id: VIRTUAL },
      handler(id) {
        const environment = this.environment.name;
        if (environment === graphEnvironment)
          return 'export const defaultLanguage = "en";\nexport const languages = {};\nexport const drafts = [];\nexport const alternates = {};\nexport const twins = [];\nexport default {};\n';
        return moduleSource(id.slice(1), environment, (file) => this.addWatchFile(file));
      },
    },
  };

  /** Whether this build proved its live pages complete, or why it could not. */
  let verified: "pending" | "complete" | { readonly failure: unknown } = "pending";

  /** Update the language files from the rendered English and report what is not ready. */
  const updateLanguages = async (json: string): Promise<void> => {
    const { pages } = Schema.decodeUnknownSync(CopyCapture)(json);
    await unlink(resolve(clientOutDir, COPY_CAPTURE_PATH.slice(1)));
    const siteGraph = await graph("client");
    const unpublishable: Array<string> = [];
    const problems = new Set<string>();
    for (const [language, options] of languages?.translated ?? []) {
      const paths = new Set(languagePages(siteGraph, language, options));
      const own = pages.filter((page) => paths.has(page.path));
      const before = await readLocale(root, language);
      const after = updateLocale(
        before,
        own.map((page) => withListing(page, siteGraph)),
        options.translate?.glossary,
      );
      const file = localePath(language);
      if (encodeLocale(after) !== encodeLocale(before)) {
        try {
          await mkdir(dirname(resolve(root, file)), { recursive: true });
          await writeFile(resolve(root, file), encodeLocale(after));
          logger?.info(`[pagegraph] Updated ${file}. Commit it.`);
        } catch (cause) {
          if (!isReadOnly(cause)) throw cause;
          logger?.warn(
            `[pagegraph] ${file} is out of date, and this checkout is read-only. Build in a writable checkout and commit the file.`,
          );
        }
      }
      const gaps = localeGaps(after);
      const unchanged = new Set(
        Object.entries(after.messages).flatMap(([id, { source, translation }]) =>
          source === translation ? [messageKey(id)] : [],
        ),
      );
      // This build compiled its pages before it rendered them, and shows English for the rest.
      const moved = [...paths].filter((path) => {
        const built = pageMessages(before, path);
        return Object.keys(pageMessages(after, path)).some(
          (key) => !(key in built) && !unchanged.has(key),
        );
      });
      const unreadable = own.flatMap((page) =>
        page.problems.map((problem) => `${page.path}: ${problem}`),
      );
      if (options.status === "live") {
        const reasons = [
          ...gaps.map(describeGap),
          ...unreadable.map((problem) => `  ${problem}`),
          ...(moved.length === 0
            ? []
            : [
                `  ${file} now lists translated messages on ${moved.join(", ")}. Commit it and build again.`,
              ]),
        ];
        if (reasons.length > 0)
          unpublishable.push(
            [
              `"${language}" is live, but its pages are not ready. Run pagegraph translate and pagegraph translate review, fix them in ${file}, or set status: "draft":`,
              ...reasons,
            ].join("\n"),
          );
        continue;
      }
      for (const problem of unreadable) problems.add(problem);
      const english = gaps.filter(({ reason }) => reason !== "unreviewed");
      if (english.length > 0)
        logger?.warn(
          [
            `[pagegraph] ${language}: ${english.length} message(s) show English. Run pagegraph translate, or fix them in ${file}:`,
            ...english.map(describeGap),
          ].join("\n"),
        );
      if (gaps.length > english.length)
        logger?.warn(
          `[pagegraph] ${language}: ${gaps.length - english.length} translation(s) not reviewed. Run pagegraph translate review.`,
        );
      if (moved.length > 0)
        logger?.warn(
          `[pagegraph] ${language}: ${file} now lists translated messages on ${moved.join(", ")}. Build again to include them.`,
        );
    }
    for (const problem of problems) logger?.warn(`[pagegraph] ${problem}`);
    if (unpublishable.length > 0) throw new Error(`[pagegraph] ${unpublishable.join("\n")}`);
  };

  const persistCopy = async (json: string): Promise<void> => {
    try {
      await updateLanguages(json);
      verified = "complete";
    } catch (cause) {
      verified = { failure: cause };
      throw cause;
    }
  };

  /** Prerendering may be off, or told to ignore errors; a live language must not ship unchecked. */
  const requireVerified: Plugin = {
    name: "pagegraph:live-languages",
    enforce: "post",
    buildApp: {
      order: "post",
      async handler() {
        const live = [...(languages?.translated ?? [])].flatMap(([language, { status }]) =>
          status === "live" ? [language] : [],
        );
        if (live.length === 0 || verified === "complete") return;
        if (verified !== "pending") throw verified.failure;
        throw new Error(
          `[pagegraph] "${live.join('", "')}" is live, but this build never read its pages. In vite.config.ts, turn on tanstackStart's prerender, pass it pages: graph.prerenderPages, and list pagegraph() after tanstackStart().`,
        );
      },
    },
  };

  return { plugins: [plugin, requireVerified], persistCopy };
}
