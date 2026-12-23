import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { cliRuntimes, root, runSuccessfully, serveAuditFixture, testedVersions } from "./consumer";

/** The Start app a reader already has when they open the quick start. */
const existingApp = path.join(root, "tests/fixtures/quick-start-app");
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
  for (const [file, code] of files) {
    const destination = path.join(directory, file);
    // eslint-disable-next-line no-await-in-loop -- Files may share parent directories.
    await mkdir(path.dirname(destination), { recursive: true });
    // eslint-disable-next-line no-await-in-loop
    await writeFile(destination, code);
  }

  const env = { ...process.env, NODE_ENV: "production", DEPLOY_ENV: "production" };
  const bin = (name: string) => path.join(directory, "node_modules/.bin", name);
  await runSuccessfully([bin("vite"), "build"], directory, { env });
  await runSuccessfully([bin("tsc"), "--noEmit"], directory, { env });
  const cli = path.join(directory, "node_modules/pagegraph/dist/cli.js");
  for (const runtime of cliRuntimes) {
    const check = JSON.parse(
      // eslint-disable-next-line no-await-in-loop -- Concurrent graph loads would share Vite's cache.
      await runSuccessfully([runtime, cli, "check", "--json"], directory, { env }),
    ) as { readonly ok: boolean };
    if (!check.ok)
      throw new Error(`pagegraph check on ${runtime} did not pass in the quick start app`);
  }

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
    { env },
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
