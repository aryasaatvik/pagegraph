import { readFile } from "node:fs/promises";
import path from "node:path";

export const root = path.resolve(import.meta.dir, "..");

export type RunResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

/** What the published CLI runs on. */
export const cliRuntimes = ["node", "bun"] as const;

type RunOptions = { readonly env?: Record<string, string | undefined> };

export const run = async (
  command: ReadonlyArray<string>,
  cwd: string,
  options: RunOptions = {},
): Promise<RunResult> => {
  const child = Bun.spawn([...command], {
    cwd,
    env: options.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
};

export const runSuccessfully = async (
  command: ReadonlyArray<string>,
  cwd: string,
  options: RunOptions = {},
): Promise<string> => {
  const result = await run(command, cwd, options);
  if (result.exitCode !== 0) {
    throw new Error(
      `${command.join(" ")} failed (${result.exitCode})\n${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout;
};

/** The exact version this checkout tests against, so an upstream release cannot break the gate. */
export const testedVersion = async (name: string): Promise<string> => {
  const manifest = JSON.parse(
    await readFile(path.join(root, "node_modules", name, "package.json"), "utf8"),
  ) as { readonly version: string };
  return manifest.version;
};

export const testedVersions = async (
  names: ReadonlyArray<string>,
): Promise<Record<string, string>> =>
  Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await testedVersion(name)] as const)),
  );

/** A site whose homepage passes every `pagegraph audit` rule. */
export const serveAuditFixture = () =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n");
      if (url.pathname === "/sitemap.xml") {
        return new Response("<urlset/>", { headers: { "content-type": "application/xml" } });
      }
      if (url.pathname === "/llms.txt") return new Response("# Fixture\n");
      return new Response(
        `<!doctype html><title>Representative packed audit fixture</title><meta name="description" content="A representative packed audit fixture with enough descriptive content for deterministic release validation."><link rel="canonical" href="${url.origin}/"><h1>Representative packed audit fixture</h1>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
