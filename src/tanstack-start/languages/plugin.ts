/** Compile the committed language files into one small module per translated page. */

import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import * as Schema from "effect/Schema";
import type { Logger, Plugin } from "vite";

import type { SeoGraph } from "../../core/graph";
import {
  decodeLocale,
  emptyLocale,
  encodeLocale,
  localeGaps,
  pageMessages,
  updateLocale,
  type LocaleFile,
} from "../../languages/locale-file";
import { languagePages, type Languages } from "./config";
import { COPY_CAPTURE_PATH } from "./copy-path";

const VIRTUAL = /^\0?virtual:pagegraph\/(?:browser-)?languages(?:\/|$)/;
const LANGUAGES_ID = "virtual:pagegraph/languages";
const BROWSER_LANGUAGES_ID = "virtual:pagegraph/browser-languages";

const localePath = (language: string): string => `pagegraph/locales/${language}.json`;

async function readLocale(root: string, language: string): Promise<LocaleFile> {
  const path = localePath(language);
  const json = await readFile(resolve(root, path), "utf8").catch((cause: unknown) => {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (json === undefined) return emptyLocale;
  try {
    return decodeLocale(json);
  } catch (cause) {
    throw new Error(`${path}: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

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

  const moduleSource = async (id: string, environment: string, watch: (file: string) => void) => {
    const names = [...(languages?.translated.keys() ?? [])];
    if (id === LANGUAGES_ID) {
      // The server binds a router synchronously, so it holds every language's page list.
      const maps = names.map((name, index) => `import l${index} from "${LANGUAGES_ID}/${name}";`);
      const entries = names.map((name, index) => `${JSON.stringify(name)}: l${index}`);
      return `${maps.join("\n")}\nexport const defaultLanguage = ${JSON.stringify(languages?.defaultLanguage ?? "en")};\nexport const languages = { ${entries.join(", ")} };\n`;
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
          return 'export const defaultLanguage = "en";\nexport const languages = {};\nexport default {};\n';
        return moduleSource(id.slice(1), environment, (file) => this.addWatchFile(file));
      },
    },
  };

  /** Update the language files from the rendered English and tell the author what is missing. */
  const persistCopy = async (json: string): Promise<void> => {
    const { pages } = Schema.decodeUnknownSync(CopyCapture)(json);
    await unlink(resolve(clientOutDir, COPY_CAPTURE_PATH.slice(1)));
    for (const problem of new Set(pages.flatMap((page) => page.problems)))
      logger?.warn(`[pagegraph] ${problem}`);
    const siteGraph = await graph("client");
    for (const [language, options] of languages?.translated ?? []) {
      const paths = new Set(languagePages(siteGraph, language, options));
      const before = await readLocale(root, language);
      const after = updateLocale(
        before,
        pages.filter((page) => paths.has(page.path)),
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
      const { missing, invalid } = localeGaps(after);
      if (missing.length > 0)
        logger?.warn(
          [
            `[pagegraph] ${language}: ${missing.length} messages have no translation and show English. Fill them in ${file}:`,
            ...missing.map(
              ({ source, pages }) => `  ${JSON.stringify(source)} (${pages.join(", ")})`,
            ),
          ].join("\n"),
        );
      for (const { source, problem } of invalid)
        logger?.warn(
          `[pagegraph] ${language}: ${JSON.stringify(source)} shows English because its translation is invalid: ${problem}`,
        );
      // This build compiled its pages before it rendered them.
      const moved = [...paths].filter((path) => {
        const built = pageMessages(before, path);
        return Object.keys(pageMessages(after, path)).some((key) => !(key in built));
      });
      if (moved.length > 0)
        logger?.warn(
          `[pagegraph] ${language}: ${file} now lists translated messages on ${moved.join(", ")}. Build again to include them.`,
        );
    }
  };

  return { plugin, persistCopy };
}
