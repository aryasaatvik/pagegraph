/**
 * Build the languages example from the packed package with languages on and off, and compare what
 * an English visitor downloads.
 */

import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { root, runSuccessfully, testedVersions } from "./consumer";
import { checkBrowser } from "./languages-browser";

const example = path.join(root, "examples/languages");

/** Compressed JavaScript an English page of a localized site may add. */
const ENGLISH_BUDGET_BYTES = 2048;

/** Copy the example and install the tarball beside the versions this checkout tests. */
const installExample = async (tarball: string, directory: string): Promise<void> => {
  await cp(example, directory, {
    recursive: true,
    filter: (file) => !["node_modules", "dist", ".tanstack"].includes(path.basename(file)),
  });
  const manifest = JSON.parse(
    await readFile(path.join(directory, "package.json"), "utf8"),
  ) as Record<"dependencies" | "devDependencies", Record<string, string>>;
  const { pagegraph: _published, ...dependencies } = manifest.dependencies;
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({
      ...manifest,
      dependencies: {
        ...(await testedVersions(Object.keys(dependencies))),
        pagegraph: `file:${tarball}`,
      },
      devDependencies: await testedVersions(Object.keys(manifest.devDependencies)),
    }),
  );
  await runSuccessfully(["bun", "install", "--ignore-scripts"], directory);
};

const buildExample = (directory: string): Promise<string> =>
  runSuccessfully([path.join(directory, "node_modules/.bin/vite"), "build"], directory, {
    env: { ...process.env, NODE_ENV: "production" },
  });

/** Every script the served HTML names, plus what those import statically. */
const initialJavaScript = async (
  directory: string,
  pathname: string,
): Promise<{ readonly gzip: number; readonly raw: number; readonly files: number }> => {
  const html = await runSuccessfully(
    [
      "node",
      "--input-type=module",
      "-e",
      `const { default: server } = await import("./dist/server/server.js");
      const response = await server.fetch(new Request("https://example.com${pathname}"));
      console.log(await response.text());
      process.exit(0);`,
    ],
    directory,
  );
  const client = path.join(directory, "dist/client");
  const pending = [...html.matchAll(/["'(](\/assets\/[^"')]+\.js)/g)].map(([, file = ""]) => file);
  if (pending.length === 0) throw new Error(`${pathname} loads no JavaScript`);
  const seen = new Set<string>();
  let gzip = 0;
  let raw = 0;
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    // eslint-disable-next-line no-await-in-loop -- Each file names the next ones.
    const code = await readFile(path.join(client, file));
    gzip += gzipSync(code, { level: 9 }).length;
    raw += code.length;
    for (const [, name = ""] of code
      .toString()
      .matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g))
      pending.push(`/assets/${name}`);
  }
  return { gzip, raw, files: seen.size };
};

/** The same app as a single-language site. */
const disableLanguages = async (directory: string): Promise<void> => {
  const file = path.join(directory, "vite.config.ts");
  const config = await readFile(file, "utf8");
  const single = config
    .replace(/\n {2}languages: \{[\s\S]*?\n {2}\},/, "")
    .replace(/prerender: \{ enabled: true/, "prerender: { enabled: false");
  if (single.includes("languages:") || single === config)
    throw new Error("Could not turn languages off in the example's Vite config");
  await writeFile(file, single);
};

const setDraft = async (directory: string): Promise<void> => {
  const file = path.join(directory, "vite.config.ts");
  const config = await readFile(file, "utf8");
  const draft = config.replace('status: "live"', 'status: "draft"');
  if (draft === config) throw new Error("The example's Spanish must be live");
  await writeFile(file, draft);
};

/**
 * Prove the packed package in the example: the language file is current, an English visitor pays
 * for little, and Chrome hydrates and navigates both languages: live in production, a draft in dev.
 */
export const checkLanguages = async (tarball: string, directory: string): Promise<void> => {
  const on = path.join(directory, "on");
  const off = path.join(directory, "off");
  await mkdir(directory, { recursive: true });
  await installExample(tarball, on);
  await cp(on, off, { recursive: true, verbatimSymlinks: true });
  await disableLanguages(off);
  await buildExample(on);
  await buildExample(off);
  await runSuccessfully([path.join(on, "node_modules/.bin/tsc"), "--noEmit"], on);

  const locale = "pagegraph/locales/es.json";
  const [committed, built] = await Promise.all(
    [example, on].map((app) => readFile(path.join(app, locale), "utf8")),
  );
  if (committed !== built)
    throw new Error(`examples/languages/${locale} is stale; build the example and commit it`);

  for (const pathname of ["/pricing", "/features"]) {
    // eslint-disable-next-line no-await-in-loop -- One Node process at a time.
    const [without, localized] = [
      await initialJavaScript(off, pathname),
      await initialJavaScript(on, pathname),
    ];
    if (without.files !== 2)
      throw new Error(
        `Without languages, ${pathname} loads ${without.files} scripts instead of its entry and its route`,
      );
    const added = localized.gzip - without.gzip;
    console.log(
      `${pathname}: ${without.gzip} bytes of gzipped JavaScript without languages, ${localized.gzip} with (${added} added)`,
    );
    if (added > ENGLISH_BUDGET_BYTES)
      throw new Error(`Languages add ${added} bytes to an English page`);
  }

  await checkBrowser(on, "preview", "live");
  await setDraft(on);
  await checkBrowser(on, "dev", "draft");
};

if (import.meta.main) {
  const [tarball, directory] = process.argv.slice(2);
  if (tarball === undefined || directory === undefined)
    throw new Error("Usage: bun scripts/languages.ts <tarball> <empty directory>");
  await checkLanguages(path.resolve(tarball), path.resolve(directory));
}
