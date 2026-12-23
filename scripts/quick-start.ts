import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { cliRuntimes, root, runSuccessfully, serveAuditFixture, testedVersions } from "./consumer";

/** A new Start app without route groups, images or SEO: what a reader has at the first step. */
const existingApp = path.join(root, "tests/fixtures/quick-start-app");
/** The blog a reader has when they follow the optional content step. */
const existingBlog = path.join(root, "tests/fixtures/quick-start-blog");
const collectionsFile = "src/lib/collections.ts";
const existingDependencies = [
  "@tanstack/react-router",
  "@tanstack/react-start",
  "react",
  "react-dom",
] as const;
const existingDevDependencies = [
  "@types/node",
  "@types/react",
  "@types/react-dom",
  "@vitejs/plugin-react",
  "typescript",
  "vite",
] as const;

/** The body of one `##` section, up to the next heading of any level. */
const section = (markdown: string, heading: string): string => {
  const [, body] = markdown.split(`\n## ${heading}\n`);
  if (body === undefined) throw new Error(`No "## ${heading}" section`);
  return body.split(/^##+ /m)[0] ?? "";
};

/** Code blocks that open with a `// <path>` comment, keyed by that path. */
export const documentedFiles = (markdown: string): Map<string, string> => {
  const files = new Map<string, string>();
  for (const [, code = ""] of markdown.matchAll(/^```tsx?\n([\s\S]*?)^```$/gm)) {
    const file = /^\/\/ ([^\s]+\.tsx?)\b/.exec(code)?.[1];
    if (file !== undefined) files.set(file, code);
  }
  return files;
};

export const quickStartFiles = (readme: string): Map<string, string> =>
  documentedFiles(section(readme, "Quick start"));

/** The packages the README tells every reader to add; `-D lighthouse` is for `audit` only. */
export const documentedInstall = (readme: string): ReadonlyArray<string> => {
  const command = /^bun add ([^-#\n][^#\n]*)/m.exec(section(readme, "Install"))?.[1];
  if (command === undefined) throw new Error("README Install section has no `bun add` command");
  return command.trim().split(/\s+/);
};

/**
 * Follow the README quick start in a Start app that installs only what the README names, then
 * build it, check it with the CLI, and request the served crawler files.
 *
 * The isolated linker is what makes this a proof: an undeclared import cannot resolve through
 * a hoisted copy.
 */
export const checkQuickStart = async (tarball: string, directory: string): Promise<void> => {
  const readme = await readFile(path.join(root, "README.md"), "utf8");
  await cp(existingApp, directory, { recursive: true });
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      dependencies: await testedVersions(existingDependencies),
      devDependencies: await testedVersions(existingDevDependencies),
    }),
  );
  await writeFile(path.join(directory, "bunfig.toml"), '[install]\nlinker = "isolated"\n');
  await runSuccessfully(["bun", "install", "--ignore-scripts"], directory);
  await runSuccessfully(
    [
      "bun",
      "add",
      "--ignore-scripts",
      ...documentedInstall(readme).map((name) => (name === "pagegraph" ? tarball : name)),
    ],
    directory,
  );
  const installed = await readdir(path.join(directory, "node_modules/.bun"));
  if (installed.some((entry) => entry.startsWith("effect@")))
    throw new Error("The quick start installed Effect; the plugin and CLI must bundle it");

  const files = quickStartFiles(readme);
  const robots = files.get("src/routes/robots[.]txt.ts");
  if (robots === undefined) throw new Error("The quick start no longer serves robots.txt");
  // The README documents this route as symmetric.
  files.set(
    "src/routes/sitemap[.]xml.ts",
    robots.replaceAll("robotsTxt", "sitemapXml").replaceAll("/robots.txt", "/sitemap.xml"),
  );
  const write = async (file: string, code: string) => {
    const destination = path.join(directory, file);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, code);
  };
  const collections = files.get(collectionsFile);
  if (collections === undefined)
    throw new Error(`The quick start no longer has ${collectionsFile}`);
  files.delete(collectionsFile);
  await Promise.all([...files].map(([file, code]) => write(file, code)));

  // A reader has no DEPLOY_ENV set, so the first pass checks the site as a preview.
  const { DEPLOY_ENV: _, ...reader } = process.env;
  const production = { ...process.env, NODE_ENV: "production", DEPLOY_ENV: "production" };
  const bin = (name: string) => path.join(directory, "node_modules/.bin", name);
  const cli = path.join(directory, "node_modules/pagegraph/dist/cli.js");
  /** Build, type-check and check the app, which must report only the images it does not have. */
  const verify = async (env: NodeJS.ProcessEnv, withoutImage: ReadonlyArray<string>) => {
    await runSuccessfully([bin("vite"), "build"], directory, { env });
    await runSuccessfully([bin("tsc"), "--noEmit"], directory, { env });
    for (const runtime of cliRuntimes) {
      const check = JSON.parse(
        // eslint-disable-next-line no-await-in-loop -- Concurrent graph loads would share Vite's cache.
        await runSuccessfully([runtime, cli, "check", "--json"], directory, { env }),
      ) as {
        readonly ok: boolean;
        readonly violations: ReadonlyArray<{ readonly rule: string; readonly path?: string }>;
      };
      const found = check.violations.map(({ rule, path: page }) => `${rule} ${page}`).toSorted();
      const expected = withoutImage.map((page) => `missing-og-image ${page}`);
      if (!check.ok || found.join() !== expected.join())
        throw new Error(
          `pagegraph check on ${runtime} did not pass as the quick start says: ${found.join(", ")}`,
        );
    }
  };
  await verify(reader, ["/pricing"]);

  const vite = files.get("vite.config.ts") ?? "";
  const withCollections = vite.replace(
    "pagegraph({",
    `pagegraph({\n      collections: "${collectionsFile}",`,
  );
  if (withCollections === vite) throw new Error("The quick start no longer registers pagegraph()");
  await cp(existingBlog, directory, { recursive: true });
  await write("vite.config.ts", withCollections);
  await write(collectionsFile, collections);
  await verify(production, ["/blog/hello-world", "/pricing"]);

  const served = await runSuccessfully(
    [
      "node",
      "--input-type=module",
      "-e",
      `const { default: server } = await import("./dist/server/server.js");
      for (const path of ["/robots.txt", "/sitemap.xml", "/pricing"]) {
        const response = await server.fetch(new Request("https://example.com" + path));
        console.log(response.status, await response.text());
      }
      process.exit(0);`,
    ],
    directory,
    { env: production },
  );
  for (const expected of [
    "Sitemap: https://example.com/sitemap.xml",
    "Disallow: /dashboard",
    "<loc>https://example.com/pricing</loc>",
    "<loc>https://example.com/blog/hello-world</loc>",
    "<title>Pricing — Example</title>",
  ]) {
    if (!served.includes(expected))
      throw new Error(`The quick start app did not serve ${expected}\n${served}`);
  }
};

/** Every file under a directory with its modification time. */
const snapshot = async (directory: string): Promise<ReadonlyArray<string>> => {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  return (
    await Promise.all(
      files.map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return `${path.relative(directory, file)} ${(await stat(file)).mtimeMs}`;
      }),
    )
  ).toSorted();
};

/**
 * Build the quick start app for Cloudflare, then check it: `check` must leave the output as it
 * found it, since `build && check && deploy` ships that directory. Node only, because the plugin
 * does not load `cloudflare.config.ts` on Bun.
 */
export const checkCloudflareOutput = async (directory: string): Promise<void> => {
  const plugin = "@cloudflare/vite-plugin";
  const { [plugin]: version } = await testedVersions([plugin]);
  await runSuccessfully(
    ["bun", "add", "--dev", "--ignore-scripts", `${plugin}@${version}`],
    directory,
  );
  await writeFile(
    path.join(directory, "src/worker.ts"),
    'export { default } from "@tanstack/react-start/server-entry";\n',
  );
  await writeFile(
    path.join(directory, "cloudflare.config.ts"),
    'export default { worker: { name: "example", entrypoint: "./src/worker.ts", compatibilityDate: "2026-09-20" } };\n',
  );
  const config = path.join(directory, "vite.config.ts");
  const vite = await readFile(config, "utf8");
  await writeFile(
    config,
    `import { cloudflare } from "${plugin}";\n${vite.replace(
      "plugins: [",
      `plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      experimental: { newConfig: { cfBuildOutput: true, types: { generate: false } } },
    }),`,
    )}`,
  );

  const env = { ...process.env, NODE_ENV: "production", DEPLOY_ENV: "production" };
  await runSuccessfully([path.join(directory, "node_modules/.bin/vite"), "build"], directory, {
    env,
  });
  const output = path.join(directory, ".cloudflare/output");
  const built = await snapshot(output);
  if (built.length === 0) throw new Error("The Cloudflare build wrote no output");
  await runSuccessfully(
    ["node", path.join(directory, "node_modules/pagegraph/dist/cli.js"), "check"],
    directory,
    { env },
  );
  const checked = existsSync(output) ? await snapshot(output) : [];
  if (checked.join("\n") !== built.join("\n"))
    throw new Error(
      `pagegraph check changed the Cloudflare build output: ${built.length} files became ${checked.length}`,
    );
};

/** `pagegraph` installed alone audits any site: no Vite, no Start, no config. */
export const checkStandaloneCli = async (
  tarball: string,
  directory: string,
  version: string,
): Promise<void> => {
  await mkdir(directory);
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ private: true, dependencies: { pagegraph: `file:${tarball}` } }),
  );
  await runSuccessfully(["npm", "install", "--ignore-scripts"], directory);
  for (const peer of ["vite", "effect", "react", "@tanstack/react-start", "lighthouse"]) {
    if (existsSync(path.join(directory, "node_modules", peer)))
      throw new Error(`Installing pagegraph alone also installed ${peer}`);
  }
  const cli = path.join(directory, "node_modules/pagegraph/dist/cli.js");
  const fixture = serveAuditFixture();
  try {
    for (const runtime of cliRuntimes) {
      // eslint-disable-next-line no-await-in-loop
      const reported = await runSuccessfully([runtime, cli, "--version"], directory);
      if (reported.trim() !== `pagegraph v${version}`)
        throw new Error(`Standalone pagegraph on ${runtime} reported ${reported.trim()}`);
      const report = JSON.parse(
        // eslint-disable-next-line no-await-in-loop
        await runSuccessfully(
          [runtime, cli, "audit", fixture.url.href, "--allow-private", "--probe-only", "--json"],
          directory,
        ),
      ) as { readonly findings: ReadonlyArray<unknown> };
      if (report.findings.length !== 0)
        throw new Error(`Standalone pagegraph audit on ${runtime} did not return a clean report`);
    }
  } finally {
    await fixture.stop(true);
  }
};
