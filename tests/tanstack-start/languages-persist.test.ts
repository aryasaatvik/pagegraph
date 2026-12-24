import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ResolvedConfig } from "vite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SeoGraph } from "../../src/core/graph";
import { decodeLocale, encodeLocale } from "../../src/languages/locale-file";
import { messageId } from "../../src/languages/message";
import { resolveLanguages } from "../../src/tanstack-start/languages/config";
import { languagesPlugin, openGraphLocale } from "../../src/tanstack-start/languages/plugin";

let root: string;
const logger = { info: vi.fn(), warn: vi.fn() };
const graph: SeoGraph = {
  nodes: new Map([
    ["/pricing", { path: "/pricing", kind: "page", source: "route", policy: { kind: "page" } }],
  ]),
  edges: [],
};
const capture = (...sources: Array<string>): string => captureWith([], ...sources);
const captureWith = (problems: Array<string>, ...sources: Array<string>): string =>
  JSON.stringify({
    pages: [
      {
        path: "/pricing",
        messages: sources.map((source) => ({ id: messageId([source]), source })),
        problems,
      },
    ],
  });

/** What a prerendering build does once it has read the pages. */
const prepare = async (json: string, status: "draft" | "live", siteGraph = graph) => {
  const { plugins, persistCopy } = languagesPlugin({
    languages: resolveLanguages({ default: "en", es: { status, pages: ["/pricing"] } }),
    graphEnvironment: "graph",
    graph: async () => siteGraph,
  });
  const [reader, gate] = plugins;
  if (reader === undefined || gate === undefined) throw new Error("Missing language plugins");
  (reader.configResolved as (config: ResolvedConfig) => void)({
    root,
    command: "build",
    logger,
    environments: { client: { build: { outDir: "dist" } } },
  } as unknown as ResolvedConfig);
  await mkdir(join(root, "dist/__pagegraph"), { recursive: true });
  await writeFile(join(root, "dist/__pagegraph/languages.json"), json);
  const { handler } = gate.buildApp as { handler: () => Promise<void> };
  return { persistCopy: () => persistCopy(json), finishBuild: handler };
};
const persist = async (json: string, status: "draft" | "live" = "draft"): Promise<void> =>
  (await prepare(json, status)).persistCopy();
const translate = async (
  translations: Record<string, string>,
  approved: Record<string, string> = {},
): Promise<void> => {
  const locale = decodeLocale(await readFile(file(), "utf8"));
  const messages = Object.fromEntries(
    Object.entries(locale.messages).map(([id, message]) => [
      id,
      {
        ...message,
        translation: translations[message.source] ?? "",
        reviewed: approved[message.source] ?? translations[message.source] ?? "",
      },
    ]),
  );
  await writeFile(file(), encodeLocale({ ...locale, messages }));
};
const file = () => join(root, "pagegraph/locales/es.json");

beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(join(tmpdir(), "pagegraph-locale-"));
  await persist(capture("Plans", "Buy"));
});
afterEach(async () => {
  await chmod(join(root, "pagegraph/locales"), 0o755);
  await rm(root, { recursive: true, force: true });
});

it("leaves a committed file alone when the copy is the same, however it was formatted", async () => {
  expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("Updated pagegraph/locales"));
  const formatted = (await readFile(file(), "utf8")).replace(
    /\[\s+"\/pricing"\s+\]/g,
    '["/pricing"]',
  );
  await writeFile(file(), formatted);
  const { mtimeMs } = await stat(file());
  await persist(capture("Buy", "Plans"));
  expect(await readFile(file(), "utf8")).toBe(formatted);
  expect((await stat(file())).mtimeMs).toBe(mtimeMs);
});

it("finishes the build on a read-only checkout and says the file is out of date", async () => {
  await chmod(file(), 0o444);
  await chmod(join(root, "pagegraph/locales"), 0o555);
  await persist(capture("Plans", "Buy"));
  expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining("read-only"));
  await persist(capture("Plans", "Sell"));
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("this checkout is read-only"));
  expect(await readFile(file(), "utf8")).not.toContain("Sell");
});

it("publishes a live language only when every message on its pages is translated", async () => {
  await translate({ Buy: "Comprar" });
  await expect(persist(capture("Plans", "Buy"), "live")).rejects.toThrow(
    '"Plans" (/pricing): no translation',
  );
  await translate({ Buy: "Comprar {name}", Plans: "Planes" });
  await expect(persist(capture("Plans", "Buy"), "live")).rejects.toThrow(
    '"Buy" (/pricing): invalid translation: expected placeholders none, found {name}',
  );
  await translate({ Buy: "Comprar", Plans: "Planes" });
  await persist(capture("Plans", "Buy"), "live");
  await expect(
    persist(captureWith(["src/plans.tsx:3: a number in <T>"], "Plans", "Buy"), "live"),
  ).rejects.toThrow("/pricing: src/plans.tsx:3: a number in <T>");
  // Only the page's own copy counts.
  await persist(capture("Plans"), "live");
});

it("publishes only what was reviewed, and only for the English it translated", async () => {
  await translate({ Buy: "Comprar", Plans: "Planes" }, { Buy: "", Plans: "Tarifas" });
  await expect(persist(capture("Plans", "Buy"), "live")).rejects.toThrow(
    /"Plans" \(\/pricing\): translation changed since it was reviewed\n.*"Buy" \(\/pricing\): translation not reviewed/,
  );
  await persist(capture("Plans", "Buy"));
  expect(logger.warn).toHaveBeenCalledWith(
    "[pagegraph] es: 2 translation(s) not reviewed. Run pagegraph translate review.",
  );
  await persist(capture("Plans", "Cancel at any time."));
  await translate({ Plans: "Planes", "Cancel at any time.": "Cancela cuando quieras." });
  await expect(persist(capture("Plans", "Cancel any time."), "live")).rejects.toThrow(
    '"Cancel any time." (/pricing): English changed since this was translated; it was "Cancel at any time."',
  );
});

it("records what is missing before it fails, so the author can fill it in", async () => {
  await translate({ Plans: "Planes" });
  await expect(persist(capture("Plans", "Sell"), "live")).rejects.toThrow('"Sell" (/pricing)');
  expect(await readFile(file(), "utf8")).toContain('"Sell"');
});

it("fails a live build that shipped a page before learning its messages", async () => {
  await translate({ Plans: "Planes", Buy: "Comprar" });
  await persist(capture("Plans"), "live");
  await expect(persist(capture("Plans", "Buy"), "live")).rejects.toThrow("build again");
  await persist(capture("Plans", "Buy"), "live");
});

it("never ends a live build that did not check its pages", async () => {
  const live = await prepare(capture("Plans", "Buy"), "live");
  await expect(live.finishBuild()).rejects.toThrow("never read its pages");
  // Start can be told to ignore a prerender error.
  await expect(live.persistCopy()).rejects.toThrow("no translation");
  await expect(live.finishBuild()).rejects.toThrow("no translation");
  await (await prepare(capture("Plans"), "draft")).finishBuild();
  await translate({ Plans: "Planes", Buy: "Comprar" });
  const ready = await prepare(capture("Plans", "Buy"), "live");
  await ready.persistCopy();
  await ready.finishBuild();
});

it.each([
  ["en", "en_US"],
  ["en-GB", "en_GB"],
  ["de", "de_DE"],
  ["pt", "pt_BR"],
  ["es-419", "es_LA"],
  ["zh-Hant", "zh_TW"],
])("names %s %s in Open Graph", (language, locale) => {
  expect(openGraphLocale(language)).toBe(locale);
});

it("publishes a new size in the build that first sees it", async () => {
  await translate({ Buy: "Comprar", Plans: "Planes" });
  await persist(capture("Plans", "Buy", "512×512"), "live");
  expect(await readFile(file(), "utf8")).toContain('"reviewed": "512×512"');
});

it("records what a head function says, not the text it produced", async () => {
  const declared: SeoGraph = {
    ...graph,
    nodes: new Map([
      [
        "/pricing",
        {
          path: "/pricing",
          kind: "page",
          source: "route",
          markdown: "rendered",
          head: { title: "Plans", description: "From $2" },
          policy: {
            kind: "page",
            head: (t) => ({ title: t("Plans"), description: t("From ${price}", { price: 2 }) }),
          },
        },
      ],
    ]),
  };
  await (await prepare(capture("Plans"), "draft", declared)).persistCopy();
  const { messages } = decodeLocale(await readFile(file(), "utf8"));
  const used = Object.values(messages).filter(({ pages }) => pages.length > 0);
  expect(used.map(({ source }) => source)).toEqual(["Plans", "From ${price}"]);
});
