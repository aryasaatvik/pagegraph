import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { root, run, runSuccessfully } from "./consumer";
import { checkLanguages } from "./languages";
import { checkPackedCli } from "./packed-cli";
import { checkCloudflareOutput, checkQuickStart, checkStandaloneCli } from "./quick-start";

type PackResult = {
  readonly name: string;
  readonly version: string;
  readonly filename: string;
  readonly files: ReadonlyArray<{ readonly path: string }>;
};

type PackageManifest = {
  readonly name: string;
  readonly version: string;
  readonly repository: { readonly type: string; readonly url: string };
  readonly homepage: string;
  readonly bugs: { readonly url: string };
  readonly bin: Record<string, string>;
  readonly exports: Record<string, Record<string, string>>;
  readonly publishConfig: { readonly access: string; readonly registry: string };
  readonly peerDependencies: Record<string, string>;
  readonly peerDependenciesMeta: Record<string, { readonly optional?: boolean }>;
  readonly devDependencies: Record<string, string>;
};

const temporary = await mkdtemp(path.join(tmpdir(), "pagegraph-release-"));
const packDirectory = path.join(temporary, "pack");
const installDirectory = path.join(temporary, "consumer");
const packageName = "pagegraph";
const repositoryUrl = "git+https://github.com/aryasaatvik/pagegraph.git";

const stripAnsi = (output: string): string =>
  // oxlint-disable-next-line eslint/no-control-regex -- Strip ANSI escape sequences from npm output.
  output.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "");

const parsePackOutput = (output: string): ReadonlyArray<PackResult> => {
  const normalized = stripAnsi(output).trim();
  const jsonStart = normalized.lastIndexOf("\n[");
  return JSON.parse(
    jsonStart === -1 ? normalized : normalized.slice(jsonStart + 1),
  ) as ReadonlyArray<PackResult>;
};

const assertPackageIdentity = (manifest: PackageManifest): void => {
  if (manifest.name !== packageName) {
    throw new Error(`Package name must be ${packageName}, received ${manifest.name}`);
  }
  if (manifest.repository.type !== "git" || manifest.repository.url !== repositoryUrl) {
    throw new Error(`Package repository must be ${repositoryUrl}`);
  }
  if (manifest.homepage !== "https://pagegraph.arya.sh") {
    throw new Error("Package homepage must point to the owned site, https://pagegraph.arya.sh");
  }
  if (manifest.bugs.url !== "https://github.com/aryasaatvik/pagegraph/issues") {
    throw new Error("Package bugs URL must point to the owned repository");
  }
  if (
    manifest.publishConfig.access !== "public" ||
    manifest.publishConfig.registry !== "https://registry.npmjs.org"
  ) {
    throw new Error("Package publish configuration must target the public npm registry");
  }
  if (JSON.stringify(manifest.bin) !== JSON.stringify({ pagegraph: "./dist/cli.js" })) {
    throw new Error("Package must expose only the pagegraph bin from dist/cli.js");
  }

  const buildEntry = (entry: string, file = entry) => ({
    types: `./dist/${file}.d.ts`,
    workerd: `./dist/build-only/${entry}.js`,
    worker: `./dist/build-only/${entry}.js`,
    browser: `./dist/build-only/${entry}.js`,
    import: `./dist/${file}.js`,
  });
  const expectedExports = {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./react": { types: "./dist/react.d.ts", import: "./dist/react.js" },
    "./tanstack-start/server": {
      types: "./dist/tanstack-start/server.d.ts",
      import: "./dist/tanstack-start/server.js",
    },
    "./tanstack-start/markdown": {
      types: "./dist/tanstack-start/markdown.d.ts",
      import: "./dist/tanstack-start/markdown.js",
    },
    "./tanstack-start/react": {
      types: "./dist/tanstack-start/react.d.ts",
      import: "./dist/tanstack-start/react.js",
    },
    "./tanstack-start/languages": {
      types: "./dist/tanstack-start/languages.d.ts",
      workerd: "./dist/tanstack-start/languages.js",
      worker: "./dist/tanstack-start/languages.js",
      browser: "./dist/tanstack-start/languages/client.js",
      import: "./dist/tanstack-start/languages.js",
    },
    "./tanstack-start/languages/server": {
      types: "./dist/tanstack-start/languages/server.d.ts",
      import: "./dist/tanstack-start/languages/server.js",
    },
    "./tanstack-start/prerender-worker": {
      types: "./dist/tanstack-start/prerender-worker.d.ts",
      import: "./dist/tanstack-start/prerender-worker.js",
    },
    "./config": buildEntry("config"),
    "./audit": buildEntry("audit"),
    "./tanstack-start": buildEntry("tanstack-start", "tanstack-start/index"),
    "./oxlint": buildEntry("oxlint"),
    "./claims": buildEntry("claims"),
  };
  if (JSON.stringify(manifest.exports) !== JSON.stringify(expectedExports)) {
    throw new Error("Package exports do not match the supported public entry points");
  }

  // Every peer belongs to the host app and stays optional: `pagegraph audit` needs none of them.
  for (const peer of Object.keys(manifest.peerDependencies)) {
    if (manifest.peerDependenciesMeta[peer]?.optional !== true) {
      throw new Error(`${peer} must remain an optional peer dependency`);
    }
  }

  if (process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_REF_TYPE === "tag") {
    const expectedTag = `v${manifest.version}`;
    if (process.env.GITHUB_REF_NAME !== expectedTag) {
      throw new Error(`GitHub releases must run from ${expectedTag}`);
    }
  }
};

try {
  await mkdir(packDirectory);
  await mkdir(installDirectory);

  const manifest = JSON.parse(
    await readFile(path.join(root, "package.json"), "utf8"),
  ) as PackageManifest;
  assertPackageIdentity(manifest);

  const packOutput = await runSuccessfully(
    ["npm", "pack", "--json", "--color=false", "--pack-destination", packDirectory],
    root,
    {
      env: {
        ...process.env,
        FORCE_COLOR: undefined,
        NO_COLOR: "1",
      },
    },
  );
  const [packed] = parsePackOutput(packOutput);
  if (packed === undefined) throw new Error("npm pack did not produce an artifact");
  if (packed.name !== manifest.name || packed.version !== manifest.version) {
    throw new Error("Packed artifact metadata does not match package.json");
  }

  const included = new Set(packed.files.map((file) => file.path));
  for (const required of [
    "dist/index.js",
    "dist/index.d.ts",
    "dist/react.js",
    "dist/react.d.ts",
    "dist/config.js",
    "dist/config.d.ts",
    "dist/audit.js",
    "dist/audit.d.ts",
    "dist/claims.js",
    "dist/claims.d.ts",
    "dist/build-only/claims.js",
    "dist/oxlint.js",
    "dist/oxlint.d.ts",
    "dist/build-only/oxlint.js",
    "dist/cli.js",
    "dist/build-only/config.js",
    "dist/build-only/audit.js",
    "dist/build-only/tanstack-start.js",
    "dist/tanstack-start/index.js",
    "dist/tanstack-start/index.d.ts",
    "dist/tanstack-start/server.js",
    "dist/tanstack-start/server.d.ts",
    "dist/tanstack-start/markdown.js",
    "dist/tanstack-start/markdown.d.ts",
    "dist/tanstack-start/react.js",
    "dist/tanstack-start/react.d.ts",
    "dist/tanstack-start/languages.js",
    "dist/tanstack-start/languages.d.ts",
    "dist/tanstack-start/languages/client.js",
    "dist/tanstack-start/languages/server.js",
    "dist/tanstack-start/languages/server.d.ts",
    "dist/tanstack-start/prerender-worker.js",
    "dist/tanstack-start/prerender-worker.d.ts",
    "README.md",
    "LICENSE",
    "package.json",
  ]) {
    if (!included.has(required)) throw new Error(`Packed artifact is missing ${required}`);
  }

  const tarball = path.join(packDirectory, packed.filename);
  const oldestEffect = manifest.peerDependencies["effect"]?.replace("^", "");
  await Bun.write(
    path.join(installDirectory, "package.json"),
    JSON.stringify(
      {
        private: true,
        type: "module",
        // `pagegraph/audit` and `pagegraph/claims` exchange Effect values with their caller, so a
        // consumer that imports them brings Effect. Install the oldest version the peer range allows.
        dependencies: {
          [packageName]: `file:${tarball}`,
          vite: manifest.devDependencies["vite"],
          effect: oldestEffect,
        },
      },
      null,
      2,
    ),
  );
  await runSuccessfully(["npm", "install", "--ignore-scripts"], installDirectory);

  await checkStandaloneCli(tarball, path.join(temporary, "standalone"), manifest.version);
  await checkQuickStart(tarball, path.join(temporary, "quick-start"));
  await checkCloudflareOutput(path.join(temporary, "quick-start"));
  await checkLanguages(tarball, path.join(temporary, "languages"));

  const installedRoot = path.join(installDirectory, "node_modules", packageName);
  const installedManifest = JSON.parse(
    await readFile(path.join(installedRoot, "package.json"), "utf8"),
  ) as PackageManifest;
  assertPackageIdentity(installedManifest);
  if (installedManifest.version !== manifest.version) {
    throw new Error("Installed packed artifact version does not match package.json");
  }
  const coreSmoke = await runSuccessfully(
    [
      "bun",
      "-e",
      `const seo = await import(${JSON.stringify(packageName)}); if (typeof seo.checkGraph !== "function" || typeof seo.renderSitemap !== "function" || typeof seo.documentMarkdown !== "function" || typeof seo.createMarkdownLock !== "function" || typeof seo.contentHash !== "function") throw new Error("core exports missing"); console.log("core exports ok")`,
    ],
    installDirectory,
  );
  if (!coreSmoke.includes("core exports ok")) throw new Error("Core export smoke test failed");

  await runSuccessfully(
    [
      "bun",
      "-e",
      `
      const m = await import("pagegraph");
      const facts = m.defineFacts({ attempts: m.fact.number(8) });
      if (m.resolveFact("attempts", facts).text !== "8") throw new Error("fact exports failed");
      const lock = m.createMarkdownLock([]);
      if (lock.version !== 1) throw new Error("markdown lock exports failed");
      const plugin = (await import("pagegraph/oxlint")).default;
      if (plugin.meta.name !== "pagegraph" || !plugin.rules["no-bare-text"] || !plugin.rules["t-children"]) throw new Error("oxlint exports failed");
    `,
    ],
    installDirectory,
  );

  if (included.has("skill-data/core/SKILL.md")) {
    throw new Error(
      "Skill source must be embedded in the CLI, not shipped as a separate runtime file",
    );
  }
  await runSuccessfully(
    [
      "npm",
      "install",
      "--no-save",
      "--ignore-scripts",
      `effect@${oldestEffect}`,
      `react@${manifest.devDependencies.react}`,
      `react-dom@${manifest.devDependencies["react-dom"]}`,
      `@tanstack/react-start@${manifest.devDependencies["@tanstack/react-start"]}`,
      `vite@${manifest.devDependencies.vite}`,
    ],
    installDirectory,
  );

  await runSuccessfully(
    [
      "bun",
      "-e",
      `
      const m = await import("pagegraph/claims");
      for (const name of ["claimsFamily", "claimsInputs", "resolveClaimsDocuments", "claimsRuns", "runClaims", "replayClaims"]) {
        if (typeof m[name] !== "function") throw new Error("Claims export missing: " + name);
      }
      if (!m.claimsInput) throw new Error("Claims input schema missing");
    `,
    ],
    installDirectory,
  );

  const publicExports = await runSuccessfully(
    [
      "bun",
      "-e",
      `await Promise.all([import(${JSON.stringify(packageName)}), import(${JSON.stringify(`${packageName}/react`)}), import(${JSON.stringify(`${packageName}/config`)}), import(${JSON.stringify(`${packageName}/audit`)}), import(${JSON.stringify(`${packageName}/claims`)}), import(${JSON.stringify(`${packageName}/tanstack-start`)})]); console.log("public exports ok")`,
    ],
    installDirectory,
  );
  if (!publicExports.includes("public exports ok")) {
    throw new Error("Public export import smoke test failed");
  }

  await runSuccessfully(
    [
      "bun",
      "-e",
      `
      const m = await import("pagegraph/react");
      for (const name of ["DocumentProvider", "T", "Title", "Section", "Fact", "Visual", "ForAgents", "ForHumans", "messageText", "CaptureAnchor", "createCollector", "finishDocument", "useCapturePage"]) {
        if (typeof m[name] !== "function") throw new Error("React authored export missing: " + name);
      }
      if (!m.CaptureRequest || typeof m.Section.Item.Link !== "function") throw new Error("React capture exports missing");
    `,
    ],
    installDirectory,
  );

  await runSuccessfully(
    [
      "bun",
      "-e",
      `
      import { mock } from "bun:test";
      mock.module("virtual:pagegraph/runtime", () => ({ graph: { nodes: [], edges: [] }, site: null, markdown: null, facts: undefined }));
      const { withMarkdown } = await import("pagegraph/tanstack-start/markdown");
      const server = withMarkdown({ fetch: async () => new Response("app") });
      const savedProcess = globalThis.process;
      const requests = ["/pricing.md", "/__pagegraph/markdown.json", "/pricing.document.json"]
        .map(path => new Request("https://example.com" + path));
      let pending;
      try {
        globalThis.process = undefined;
        pending = requests.map(request => server.fetch(request));
      } finally {
        globalThis.process = savedProcess;
      }
      const responses = await Promise.all(pending);
      if (await responses[0].text() !== "app" || responses[1]?.status !== 404 || responses[2]?.status !== 404)
        throw new Error("Capture gating failed without Node compatibility");
    `,
    ],
    installDirectory,
  );

  await checkPackedCli(installDirectory, manifest.version);

  // A Worker or browser bundle resolves build entries to a stub that names the mistake.
  for (const entry of ["config", "audit", "tanstack-start", "oxlint", "claims"]) {
    const specifier = `${packageName}/${entry}`;
    const runtime = await run(
      [
        "node",
        "--conditions=workerd",
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(specifier)})`,
      ],
      installDirectory,
    );
    if (runtime.exitCode === 0 || !runtime.stderr.includes(`"${specifier}" is build-time only`)) {
      throw new Error(
        `${specifier} did not fail loud under the workerd condition\n${runtime.stderr}`,
      );
    }
  }
  // Published entries reach only the packages their documentation names.
  const externalImports = async (entry: string): Promise<Set<string>> => {
    const specifiers = new Set<string>();
    const seen = new Set<string>();
    const pending = [path.join(installedRoot, entry)];
    // Parse imports so bundled dependency documentation cannot look like external modules.
    const scanner = new Bun.Transpiler({ loader: "js" });
    while (pending.length > 0) {
      const file = pending.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const { path: specifier } of scanner.scan(await readFile(file, "utf8")).imports) {
        if (specifier.startsWith(".")) pending.push(path.resolve(path.dirname(file), specifier));
        else specifiers.add(specifier);
      }
    }
    return specifiers;
  };
  for (const [entry, allowed] of [
    ["dist/index.js", []],
    ["dist/react.js", ["@tanstack/react-router", "react", "react/jsx-runtime"]],
    ["dist/tanstack-start/server.js", ["virtual:pagegraph/runtime"]],
    [
      "dist/tanstack-start/markdown.js",
      [
        "react",
        "react/jsx-runtime",
        "react-dom/server",
        "@tanstack/react-router",
        "@tanstack/react-start/server",
        "@tanstack/react-router/ssr/server",
        "virtual:pagegraph/runtime",
      ],
    ],
    ["dist/tanstack-start/react.js", ["react", "react/jsx-runtime", "@tanstack/react-router"]],
    ["dist/tanstack-start/prerender-worker.js", ["virtual:pagegraph/prerender-server"]],
    ["dist/config.js", []],
    ["dist/tanstack-start/index.js", ["vite", "@tanstack/router-generator", /^node:/]],
  ] as const) {
    const unexpected = [...(await externalImports(entry))].filter(
      (specifier) =>
        !(allowed as ReadonlyArray<string | RegExp>).some((rule) =>
          typeof rule === "string" ? rule === specifier : rule.test(specifier),
        ),
    );
    if (unexpected.length > 0)
      throw new Error(`${entry} imports undeclared modules: ${unexpected.join(", ")}`);
  }

  const core = await runSuccessfully(
    [
      "node",
      "--conditions=workerd",
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(packageName)}); console.log(typeof m.pageHeads)`,
    ],
    installDirectory,
  );
  if (core.trim() !== "function")
    throw new Error("pagegraph did not load under the workerd condition");

  const typeConsumer = path.join(installDirectory, "consumer.ts");
  await Bun.write(
    typeConsumer,
    `
    import { checkGraph, pageHeads, defineFacts, fact } from "pagegraph";
    import { createSeo } from "pagegraph/react";
    import { Audit, compareAuditReports } from "pagegraph/audit";
    import { claimsFamily, claimsInput } from "pagegraph/claims";
    import { defineSeoConfig } from "pagegraph/config";
    import { Decision } from "effect/ai";
    import { withMarkdown } from "pagegraph/tanstack-start/markdown";
    const rules = Decision.make({
      input: claimsInput,
      decisions: { unsupported: Decision.probability({ instructions: "Unsupported?" }) },
    });
    void [checkGraph, pageHeads, defineFacts({ count: fact.number(1) }), createSeo, defineSeoConfig, withMarkdown, Audit, compareAuditReports, claimsFamily(rules)];
  `,
  );
  await runSuccessfully(
    [
      path.join(root, "node_modules", ".bin", "tsc"),
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--module",
      "Preserve",
      "--moduleResolution",
      "Bundler",
      "--target",
      "ES2023",
      typeConsumer,
    ],
    installDirectory,
  );

  // Prove an invalid installed export is rejected by the same consumer boundary.
  const manifestPath = path.join(installedRoot, "package.json");
  const originalManifest = await readFile(manifestPath, "utf8");
  try {
    const broken = JSON.parse(originalManifest);
    broken.exports["."].import = "./dist/missing-entry.js";
    await Bun.write(manifestPath, JSON.stringify(broken));
    const rejected = await run(
      ["node", "--input-type=module", "-e", 'await import("pagegraph")'],
      installDirectory,
    );
    if (rejected.exitCode === 0 || !rejected.stderr.includes("missing-entry.js")) {
      throw new Error("Broken installed export did not fail the artifact boundary");
    }
  } finally {
    await Bun.write(manifestPath, originalManifest);
  }

  console.log(
    `Validated ${packed.filename} from isolated consumers, the README quick start, the languages example, and a CLI-only install`,
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
