import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ResolvedConfig } from "vite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SeoGraph } from "../../src/core/graph";
import { messageId } from "../../src/languages/message";
import { resolveLanguages } from "../../src/tanstack-start/languages/config";
import { languagesPlugin } from "../../src/tanstack-start/languages/plugin";

let root: string;
const logger = { info: vi.fn(), warn: vi.fn() };
const graph: SeoGraph = {
  nodes: new Map([
    ["/pricing", { path: "/pricing", kind: "page", source: "route", policy: { kind: "page" } }],
  ]),
  edges: [],
};
const capture = (...sources: Array<string>): string =>
  JSON.stringify({
    pages: [
      {
        path: "/pricing",
        messages: sources.map((source) => ({ id: messageId([source]), source })),
        problems: [],
      },
    ],
  });

/** What a prerendering build does once it has read the pages. */
const persist = async (json: string): Promise<void> => {
  const { plugin, persistCopy } = languagesPlugin({
    languages: resolveLanguages({ default: "en", es: { status: "draft", pages: ["/pricing"] } }),
    graphEnvironment: "graph",
    graph: async () => graph,
  });
  (plugin.configResolved as (config: ResolvedConfig) => void)({
    root,
    command: "build",
    logger,
    environments: { client: { build: { outDir: "dist" } } },
  } as unknown as ResolvedConfig);
  await mkdir(join(root, "dist/__pagegraph"), { recursive: true });
  await writeFile(join(root, "dist/__pagegraph/languages.json"), json);
  await persistCopy(json);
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
