import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { cliRuntimes, run, runSuccessfully, serveAuditFixture } from "./consumer";

type AuditFinding = {
  readonly scanner: string;
  readonly target: string;
  readonly severity: "structural" | "editorial";
  readonly rule: string;
  readonly message: string;
};

type AuditReport = {
  readonly schemaVersion: number;
  generatedAt: string;
  readonly targets: ReadonlyArray<string>;
  readonly results: Array<{
    readonly failure: { readonly message: string } | null;
    readonly findings: Array<AuditFinding>;
  }>;
  readonly findings: Array<AuditFinding>;
};

/** A TypeScript config that imports a neighbour without an extension and reads a `.env` value. */
const writeConfig = async (directory: string): Promise<void> => {
  await writeFile(path.join(directory, ".env"), "PAGEGRAPH_FIXTURE_ORIGIN=https://example.com\n");
  await mkdir(path.join(directory, "seo"), { recursive: true });
  await writeFile(
    path.join(directory, "seo/coverage.ts"),
    `export const coverage: Array<{ path: string; minInbound: number }> = [];\n`,
  );
  await writeFile(
    path.join(directory, "pagegraph.config.ts"),
    `import { defineSeoConfig } from "pagegraph/config";
import { coverage } from "./seo/coverage";

export default defineSeoConfig({
  coverage,
  loadGraph: async () => ({
    graph: {
      nodes: new Map([["/", { path: "/", kind: "page", source: "route", policy: { kind: "page" } }]]),
      edges: [],
    },
    site: { origin: process.env.PAGEGRAPH_FIXTURE_ORIGIN!, indexable: true, robots: { disallow: [] } },
    dispose: async () => {},
  }),
});
`,
  );
};

/** Stands in for Lighthouse to show which runtime the CLI spawned it with. */
const writeLighthouse = async (directory: string): Promise<void> => {
  const lighthouse = path.join(directory, "node_modules/lighthouse");
  await mkdir(path.join(lighthouse, "cli"), { recursive: true });
  await writeFile(
    path.join(lighthouse, "package.json"),
    JSON.stringify({ name: "lighthouse", version: "13.0.0", type: "module" }),
  );
  await writeFile(
    path.join(lighthouse, "cli/index.js"),
    `console.error("spawned on " + (process.versions.bun ? "bun" : "node"));\nprocess.exit(1);\n`,
  );
};

const checkOn = async (runtime: string, directory: string, version: string): Promise<void> => {
  const command = [runtime, path.join(directory, "node_modules/pagegraph/dist/cli.js")];
  const pagegraph = (...args: ReadonlyArray<string>) =>
    runSuccessfully([...command, ...args], directory);
  const fail = (message: string): never => {
    throw new Error(`Packed pagegraph on ${runtime}: ${message}`);
  };

  const help = await pagegraph("--help");
  for (const expected of ["pagegraph <subcommand>", "audit", "diff", "check", "sitemap"]) {
    if (!help.includes(expected)) fail(`--help does not mention ${expected}`);
  }
  const reported = (await pagegraph("--version")).trim();
  if (reported !== `pagegraph v${version}`) fail(`--version printed ${reported}`);
  const skill = await pagegraph("skills", "get", "core");
  if (!skill.startsWith("---\nname: core\n") || !skill.includes("# Pagegraph and TanStack Start"))
    fail("did not serve its embedded integration skill");

  // The graph loader's contract rejects a missing origin, so passing also proves `.env` was read.
  const check = JSON.parse(await pagegraph("check", "--json")) as {
    readonly ok?: unknown;
    readonly structural?: unknown;
  };
  if (check.ok !== true || check.structural !== 0) fail("check rejected the consumer config");

  const fixture = serveAuditFixture();
  try {
    const audit = JSON.parse(
      await pagegraph("audit", fixture.url.href, "--allow-private", "--probe-only", "--json"),
    ) as AuditReport;
    if (audit.schemaVersion !== 1 || audit.findings.length !== 0)
      fail("audit did not return the expected clean report");

    const spawned = await run(
      [...command, "audit", fixture.url.href, "--allow-private", "--json"],
      directory,
    );
    if (!spawned.stdout.includes(`spawned on ${runtime}`))
      fail(`audit did not run Lighthouse\n${spawned.stdout}${spawned.stderr}`);

    const beforePath = path.join(directory, "audit-before.json");
    const afterPath = path.join(directory, "audit-after.json");
    await writeFile(beforePath, JSON.stringify(audit));
    const after = structuredClone(audit);
    after.generatedAt = "2026-08-30T00:05:00.000Z";
    await writeFile(afterPath, JSON.stringify(after));
    const unchanged = JSON.parse(await pagegraph("diff", beforePath, afterPath, "--json")) as {
      readonly kind?: unknown;
      readonly outcome?: unknown;
    };
    if (unchanged.kind !== "audit-diff" || unchanged.outcome !== "unchanged")
      fail("diff did not ignore timestamp volatility");

    const target = after.targets[0];
    const result = after.results[0];
    if (target === undefined || result === undefined)
      throw new Error("Packed audit fixture did not contain a target and scanner result");
    const finding: AuditFinding = {
      scanner: "rules",
      target,
      severity: "structural",
      rule: "release-fixture-regression",
      message: "Representative structural regression.",
    };
    result.findings.push(finding);
    after.findings.push(finding);
    await writeFile(afterPath, JSON.stringify(after));
    const regressed = await run([...command, "diff", beforePath, afterPath, "--json"], directory);
    if (regressed.exitCode !== 1 || !regressed.stderr.includes("1 structural"))
      fail("diff did not fail on a structural regression");
    if ((JSON.parse(regressed.stdout) as { readonly outcome?: unknown }).outcome !== "regressed")
      fail("diff did not preserve JSON output on regression");
  } finally {
    await fixture.stop(true);
  }
};

/** The same commands on every supported runtime, from the installed tarball. */
export const checkPackedCli = async (directory: string, version: string): Promise<void> => {
  await writeConfig(directory);
  await writeLighthouse(directory);
  // The bin itself has to be executable and name a runtime the consumer has.
  await runSuccessfully(
    [path.join(directory, "node_modules/.bin/pagegraph"), "--version"],
    directory,
  );
  for (const runtime of cliRuntimes) {
    // eslint-disable-next-line no-await-in-loop -- Both runtimes write the same report files.
    await checkOn(runtime, directory, version);
  }
};
