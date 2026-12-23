import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  existsSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";
import { Decision } from "effect/ai";
import { afterAll, describe, expect, it } from "vitest";

import { claimsInput, claimsRuns } from "../../src/claims";
import { writeAnswers } from "../../src/decide/cache";
import { decisionUses } from "../../src/decide/run";
import { createServer } from "node:http";
import type { Facts } from "../../src/markdown/facts";
import { hashDocument, type PageDocument } from "../../src/markdown/document";
import { readMarkdownCapture, readDevMarkdownCapture } from "../../src/markdown/documents";

const cli = fileURLToPath(new URL("../../src/cli/bin.ts", import.meta.url));
const repository = fileURLToPath(new URL("../../", import.meta.url));
const directories: Array<string> = [];
const content = {
  path: "/",
  title: "Reliable messages",
  description: "Messages for teams",
  sections: [
    {
      kind: "prose",
      id: "intro",
      body: [
        {
          type: "visual" as const,
          text: "Reliable delivery",
          source: "home.tsx:1",
          audience: "all" as const,
        },
      ],
      items: [],
      source: "home.tsx:1",
      audience: "all" as const,
    },
  ],
  messages: [],
  facts: [],
};
const document: PageDocument = { ...content, hash: hashDocument(content) };
const heads = [{ path: "/about", title: "About the team", description: "Our people" }];
const rules = Decision.make({
  input: claimsInput,
  decisions: { unsupported: Decision.probability({ instructions: "Is this claim unsupported?" }) },
});
const claims = { rules, model: "typesafe/jev" };

function app(withClaims = false): string {
  const root = mkdtempSync(join(tmpdir(), "pagegraph-markdown-cli-"));
  directories.push(root);
  mkdirSync(join(root, "src/routes"), { recursive: true });
  writeFileSync(join(root, "src/routes/__root.ts"), "export const Route = { options: {} };\n");
  mkdirSync(join(root, ".pagegraph/documents"), { recursive: true });
  writeFileSync(join(root, ".pagegraph/documents/index.json"), JSON.stringify(document));
  writeFileSync(join(root, ".pagegraph/heads.json"), JSON.stringify(heads));
  writeFileSync(
    join(root, "vite.config.ts"),
    `
import { pagegraph } from ${JSON.stringify(resolve(repository, "src/tanstack-start/plugin.ts"))};
${
  withClaims
    ? `import { Decision } from ${JSON.stringify(resolve(repository, "node_modules/effect/dist/ai/index.js"))};
import { claimsInput } from ${JSON.stringify(resolve(repository, "src/claims.ts"))};`
    : ""
}
export default { plugins: [pagegraph({ origin: "https://example.com", markdown: { origin: "https://example.com" }${withClaims ? ', claims: { model: "typesafe/jev", rules: Decision.make({ input: claimsInput, decisions: { unsupported: Decision.probability({ instructions: "Is this claim unsupported?" }) } }) }' : ""} })] };
`,
  );
  return root;
}
function graphConfig(root: string, appRoot = root) {
  writeFileSync(
    join(root, "pagegraph.config.mjs"),
    `
import { tanstackStartGraph } from ${JSON.stringify(resolve(repository, "src/tanstack-start/load.ts"))};
export default { loadGraph: tanstackStartGraph({ root: ${JSON.stringify(appRoot)} }) };
`,
  );
}
function run(root: string, args: ReadonlyArray<string>) {
  return spawnSync("bun", [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => key !== "TYPESAFE_API_KEY" && key !== "OPENROUTER_API_KEY",
      ),
    ),
  });
}
function runAsync(root: string, args: ReadonlyArray<string>) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn("bun", [cli, ...args], {
        cwd: root,
        env: Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) => key !== "TYPESAFE_API_KEY" && key !== "OPENROUTER_API_KEY",
          ),
        ),
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (data) => {
        stdout += data.toString();
      });
      child.stderr.on("data", (data) => {
        stderr += data.toString();
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    },
  );
}

async function cache(root: string, probability: number, model = claims.model, facts: Facts = {}) {
  for (const run of claimsRuns(root, [document], heads, facts, { ...claims, model })) {
    const names = Object.keys(claims.rules.decisions);
    for (const { key } of decisionUses(run))
      await Effect.runPromise(
        writeAnswers(
          run.cache,
          key,
          Object.fromEntries(names.map((name) => [name, { probability }])),
        ),
      );
  }
}

afterAll(() =>
  directories.forEach((directory) => rmSync(directory, { recursive: true, force: true })),
);

describe("markdown CLI", () => {
  it("prints the twin and finds section and head-only matches", () => {
    const root = app();
    const show = run(root, ["markdown", "show", "/"]);
    expect(show.status, show.stderr).toBe(0);
    expect(show.stdout).toContain("# Reliable messages\n\nURL: https://example.com/");
    expect(show.stdout).toContain("Reliable delivery");
    const find = run(root, ["markdown", "find", "reliable", "--json"]);
    expect(find.status, find.stderr).toBe(0);
    expect(
      JSON.parse(find.stdout).matches.map((match: { section: string }) => match.section),
    ).toEqual(["head", "intro"]);
    const about = run(root, ["markdown", "show", "/about"]);
    expect(about.stdout).toContain("# About the team");
  }, 90_000);

  it("writes and checks a lock including head-only pages, then fails on drift", () => {
    const root = app();
    const missing = run(root, ["markdown", "lock", "--check"]);
    expect(missing.status).toBe(1);
    const write = run(root, ["markdown", "lock", "--json"]);
    expect(write.status, write.stderr).toBe(0);
    expect(JSON.parse(write.stdout).pages).toBe(2);
    const check = run(root, ["markdown", "lock", "--check"]);
    expect(check.status, check.stderr).toBe(0);
    writeFileSync(
      join(root, ".pagegraph/heads.json"),
      JSON.stringify([...heads, { path: "/new", title: "New", description: "Added" }]),
    );
    const stale = run(root, ["markdown", "lock", "--check"]);
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("out of date");
  }, 120_000);

  it("rejects tampered document hashes", async () => {
    const root = app();
    writeFileSync(
      join(root, ".pagegraph/documents/index.json"),
      JSON.stringify({ ...document, title: "Changed" }),
    );
    await expect(readMarkdownCapture(root, "https://example.com")).rejects.toThrow("hash");
  });

  it("reads decoded Unicode and space paths from stored captures", async () => {
    const root = app();
    mkdirSync(join(root, ".pagegraph/documents/guides"));
    for (const path of ["/guides/café", "/guides/hello world"]) {
      const page = { ...content, path };
      writeFileSync(
        join(root, `.pagegraph/documents${path}.json`),
        JSON.stringify({ ...page, hash: hashDocument(page) }),
      );
    }
    writeFileSync(
      join(root, ".pagegraph/heads.json"),
      JSON.stringify([{ ...heads[0], path: "/équipe" }]),
    );
    const capture = await readMarkdownCapture(root, "https://example.com");
    expect(capture.documents.map((document) => document.path)).toEqual([
      "/",
      "/guides/café",
      "/guides/hello world",
    ]);
    const shown = run(root, ["markdown", "show", "/guides/hello world"]);
    expect(shown.status, shown.stderr).toBe(0);
    expect(shown.stdout).toContain("Reliable delivery");
  }, 30_000);

  it.each([
    "/../escape",
    "/guides//email",
    "/guides/",
    "/guides\\email",
    "/guides?email",
    "/guides\u0000email",
    "/guides/*",
  ])("rejects unsafe captured paths: %j", async (path) => {
    const root = app();
    writeFileSync(join(root, ".pagegraph/heads.json"), JSON.stringify([{ ...heads[0], path }]));
    await expect(readMarkdownCapture(root, "https://example.com")).rejects.toThrow(
      "Invalid captured page path",
    );
  });

  it("reads and verifies the development bundle", async () => {
    const page = { ...content, path: "/guides/café and tea" };
    const decodedDocument = { ...page, hash: hashDocument(page) };
    const server = createServer((request, response) => {
      expect(request.url).toBe("/__pagegraph/markdown.json");
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({
          origin: "https://example.com",
          documents: [decodedDocument],
          heads: [{ ...heads[0], path: "/équipe and team" }],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing listening port");
    try {
      expect(
        (await readDevMarkdownCapture(`http://127.0.0.1:${address.port}`)).documents[0],
      ).toEqual(decodedDocument);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

describe("claims CLI", () => {
  it.each([false, true])(
    "uses mode-specific settings and facts under --dev with CLI config=%s",
    async (withConfig) => {
      const root = app(true);
      if (withConfig) graphConfig(root);
      const productionFacts: Facts = { plan: { kind: "text", value: "Paid", text: "Paid" } };
      const developmentFacts: Facts = { plan: { kind: "text", value: "Preview", text: "Preview" } };
      writeFileSync(
        join(root, "src/production-facts.ts"),
        `export const facts = ${JSON.stringify(productionFacts)};`,
      );
      writeFileSync(
        join(root, "src/development-facts.ts"),
        `export const facts = ${JSON.stringify(developmentFacts)};`,
      );
      const config = readFileSync(join(root, "vite.config.ts"), "utf8")
        .replace("export default { plugins:", "export default ({ command, mode }) => ({ plugins:")
        .replace("})] };", "})] });")
        .replaceAll(
          '"https://example.com"',
          '(command === "build" && mode === "production" ? "https://build.example.com" : "https://dev.example.com")',
        )
        .replace(
          "pagegraph({ origin:",
          'pagegraph({ facts: command === "build" && mode === "production" ? "src/production-facts.ts" : "src/development-facts.ts", origin:',
        )
        .replace(
          'model: "typesafe/jev"',
          'model: command === "build" && mode === "production" ? "typesafe/jev" : "typesafe/jev-preview"',
        );
      writeFileSync(join(root, "vite.config.ts"), config);
      await cache(root, 0.1, claims.model, productionFacts);
      await cache(root, 0.9, "typesafe/jev-preview", developmentFacts);
      const built = run(root, ["claims", "check", "--json"]);
      expect(built.status, built.stderr).toBe(0);
      expect(JSON.parse(built.stdout)).toMatchObject({ asked: 0, cached: 3 });
      const builtTwin = run(root, ["markdown", "show", "/"]);
      expect(builtTwin.status, builtTwin.stderr).toBe(0);
      expect(builtTwin.stdout).toContain("URL: https://build.example.com/");
      const server = createServer((_request, response) => {
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({ origin: "https://dev.example.com", documents: [document], heads }),
        );
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (address === null || typeof address === "string")
        throw new Error("Missing listening port");
      const dev = `http://127.0.0.1:${address.port}`;
      try {
        const live = await runAsync(root, ["claims", "check", "--dev", dev, "--json"]);
        expect(live.status, live.stderr).toBe(1);
        expect(JSON.parse(live.stdout)).toMatchObject({ asked: 0, cached: 3 });
        expect(JSON.parse(live.stdout).findings).toHaveLength(3);
        const twin = await runAsync(root, ["markdown", "show", "/", "--dev", dev]);
        expect(twin.status, twin.stderr).toBe(0);
        expect(twin.stdout).toContain("URL: https://dev.example.com/");
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
    60_000,
  );

  it("keeps graph-only checks working with a Vite config that has no pagegraph plugin", () => {
    const root = app();
    writeFileSync(join(root, "vite.config.ts"), "export default { plugins: [] };\n");
    writeFileSync(
      join(root, "pagegraph.config.mjs"),
      `export default { loadGraph: async () => ({ graph: { nodes: new Map(), edges: [] }, site: { origin: "https://example.com", indexable: true, robots: { disallow: [] } }, dispose: async () => {} }) };`,
    );
    const result = run(root, ["check", "--json"]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, violations: [] });
    expect(JSON.parse(result.stdout).claims).toBeUndefined();
    const markdown = run(root, ["markdown", "show", "/"]);
    expect(markdown.status).toBe(1);
    expect(markdown.stderr).toContain("Markdown capture is not configured in the graph loader");
  }, 60_000);

  it("does not resolve unrelated Vite settings for standalone graphs", () => {
    const root = app();
    writeFileSync(
      join(root, "vite.config.ts"),
      'throw new Error("Broken Vite settings"); export default { plugins: [] };\n',
    );
    writeFileSync(
      join(root, "pagegraph.config.mjs"),
      `export default { loadGraph: async () => ({ graph: { nodes: new Map(), edges: [] }, site: { origin: "https://example.com", indexable: true, robots: { disallow: [] } }, dispose: async () => {} }) };`,
    );
    const result = run(root, ["check", "--json"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain("Broken Vite settings");
  }, 60_000);

  it("reads live captures for markdown and claims without requiring a build", async () => {
    const root = app(true);
    await cache(root, 0.1);
    rmSync(join(root, ".pagegraph/documents"), { recursive: true });
    rmSync(join(root, ".pagegraph/heads.json"));
    const server = createServer((_request, response) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ origin: "https://example.com", documents: [document], heads }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing listening port");
    const dev = `http://127.0.0.1:${address.port}`;
    try {
      const show = await runAsync(root, ["markdown", "show", "/", "--dev", dev]);
      expect(show.status, show.stderr).toBe(0);
      expect(show.stdout).toContain("Reliable delivery");
      const result = await runAsync(root, ["claims", "check", "--dev", dev, "--json"]);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ asked: 0, cached: 3 });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }, 60_000);

  it("pagegraph check replays claims offline and names missing answers", async () => {
    const root = app(true);
    graphConfig(root);
    const missing = run(root, ["check", "--json"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("pagegraph claims check");
    await cache(root, 0.1);
    const passed = run(root, ["check", "--json"]);
    expect(passed.status, passed.stderr).toBe(0);
    expect(JSON.parse(passed.stdout).claims).toMatchObject({ asked: 0, cached: 3 });
    await cache(root, 0.9);
    const failed = run(root, ["check", "--json"]);
    expect(failed.status).toBe(1);
    expect(JSON.parse(failed.stdout).ok).toBe(false);
    expect(JSON.parse(failed.stdout).claims.findings).toHaveLength(3);
  }, 90_000);

  it.each([false, true])(
    "uses the loader's app when the nearest Vite config has pagegraph=%s",
    async (nearestPlugin) => {
      const root = app(nearestPlugin);
      const target = app(true);
      if (!nearestPlugin)
        writeFileSync(join(root, "vite.config.ts"), "export default { plugins: [] };\n");
      graphConfig(root, target);
      const missing = run(root, ["check", "--json"]);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("pagegraph claims check");
      await cache(target, 0.9);
      if (nearestPlugin) await cache(root, 0.1);
      const failed = run(root, ["check", "--json"]);
      expect(failed.status, failed.stderr).toBe(1);
      expect(JSON.parse(failed.stdout).claims).toMatchObject({ asked: 0, cached: 3 });
      expect(JSON.parse(failed.stdout).claims.findings).toHaveLength(3);
      const claimsCheck = run(root, ["claims", "check", "--json"]);
      expect(claimsCheck.status, claimsCheck.stderr).toBe(1);
      expect(JSON.parse(claimsCheck.stdout).findings).toHaveLength(3);
      const twin = run(root, ["markdown", "show", "/about"]);
      expect(twin.status, twin.stderr).toBe(0);
      expect(twin.stdout).toContain("About the team");
    },
    120_000,
  );

  it.each([false, true])(
    "uses Vite's subdirectory root for all artifacts with CLI config=%s",
    async (withConfig) => {
      const root = app(true);
      const appRoot = join(root, "app");
      mkdirSync(appRoot);
      renameSync(join(root, "src"), join(appRoot, "src"));
      renameSync(join(root, ".pagegraph"), join(appRoot, ".pagegraph"));
      writeFileSync(
        join(root, "vite.config.ts"),
        readFileSync(join(root, "vite.config.ts"), "utf8").replace(
          "export default { plugins:",
          `export default { root: ${JSON.stringify(appRoot)}, plugins:`,
        ),
      );
      const facts: Facts = { plan: { kind: "text", value: "Free", text: "Free" } };
      writeFileSync(
        join(appRoot, "src/facts.ts"),
        `export const facts = ${JSON.stringify(facts)};`,
      );
      writeFileSync(
        join(root, "vite.config.ts"),
        readFileSync(join(root, "vite.config.ts"), "utf8").replace(
          "pagegraph({ origin:",
          'pagegraph({ facts: "src/facts.ts", origin:',
        ),
      );
      if (withConfig) graphConfig(root);
      // Answers committed under the resolved root must be reused without credentials.
      await cache(appRoot, 0.1, claims.model, facts);
      const show = run(root, ["markdown", "show", "/"]);
      expect(show.status, show.stderr).toBe(0);
      expect(show.stdout).toContain("Reliable delivery");
      const head = run(root, ["markdown", "show", "/about"]);
      expect(head.status, head.stderr).toBe(0);
      expect(head.stdout).toContain("About the team");
      const lock = run(root, ["markdown", "lock"]);
      expect(lock.status, lock.stderr).toBe(0);
      expect(existsSync(join(appRoot, ".pagegraph/markdown.lock.json"))).toBe(true);
      const checked = run(root, ["markdown", "lock", "--check"]);
      expect(checked.status, checked.stderr).toBe(0);
      const replay = run(root, ["claims", "check", "--json"]);
      expect(replay.status, replay.stderr).toBe(0);
      expect(JSON.parse(replay.stdout)).toMatchObject({ asked: 0, cached: 3 });
      expect(readdirSync(join(appRoot, ".pagegraph/decisions/claims")).length).toBeGreaterThan(0);
      expect(existsSync(join(root, ".pagegraph"))).toBe(false);
      if (withConfig) {
        const check = run(root, ["check", "--json"]);
        expect(check.status, check.stderr).toBe(0);
        expect(JSON.parse(check.stdout).claims).toMatchObject({ asked: 0, cached: 3 });
      }
    },
    120_000,
  );

  it("refresh bypasses valid committed answers and requires model credentials", async () => {
    const root = app(true);
    await cache(root, 0.1);
    const refreshed = run(root, ["claims", "check", "--refresh", "--json"]);
    expect(refreshed.status).toBe(1);
    expect(refreshed.stderr).toContain("TYPESAFE_API_KEY");
  }, 60_000);

  it("replays committed answers without credentials and reports cached counts", async () => {
    const root = app(true);
    await cache(root, 0.1);
    const result = run(root, ["claims", "check", "--json"]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ asked: 0, cached: 3, findings: [] });
  }, 60_000);

  it("prints cached violations as JSON and exits nonzero", async () => {
    const root = app(true);
    await cache(root, 0.9);
    const result = run(root, ["claims", "check", "--json"]);
    expect(result.status, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ asked: 0, cached: 3 });
    expect(JSON.parse(result.stdout).findings[0].rule).toBe("unsupported");
  }, 60_000);

  it("records each environment's answers and prunes only what none of them uses", async () => {
    const root = app(true);
    const answers = join(root, ".pagegraph/decisions/claims");
    const files = () => readdirSync(answers).filter((name) => name.endsWith(".json"));
    writeFileSync(
      join(root, "vite.config.ts"),
      readFileSync(join(root, "vite.config.ts"), "utf8")
        .replace("export default { plugins:", "export default ({ command }) => ({ plugins:")
        .replace("})] };", "})] });")
        .replace(
          'model: "typesafe/jev"',
          'model: command === "build" ? "typesafe/jev" : "typesafe/jev-preview"',
        ),
    );
    graphConfig(root);
    await cache(root, 0.1);
    await cache(root, 0.1, "typesafe/jev-preview");
    await cache(root, 0.1, "typesafe/retired");
    const kept = files().length - 3;
    const server = createServer((_request, response) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ origin: "https://example.com", documents: [document], heads }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing listening port");
    const dev = `http://127.0.0.1:${address.port}`;
    const production = ["--environment", "build-production"];
    try {
      // The gate reports without writing a record or deleting an answer.
      const gate = await runAsync(root, ["check", "--json"]);
      expect(JSON.parse(gate.stdout).claims.answers).toEqual({
        environment: "build-production",
        recorded: false,
        unused: 6,
        carried: 0,
      });
      expect(existsSync(join(answers, "usage"))).toBe(false);
      const early = await runAsync(root, ["claims", "prune", ...production]);
      expect(early.status).toBe(1);
      expect(early.stderr).toContain("Run pagegraph claims check before pruning");

      const built = await runAsync(root, ["claims", "check"]);
      expect(built.status, built.stderr).toBe(0);
      expect(built.stdout).toContain("6 committed answer(s) are unused");
      const unnamed = await runAsync(root, ["claims", "prune"]);
      expect(unnamed.status).toBe(1);
      expect(unnamed.stderr).toContain("--environment build-production");
      const unrecorded = await runAsync(root, [
        "claims",
        "prune",
        ...production,
        "--environment",
        "serve-development",
      ]);
      expect(unrecorded.status).toBe(1);
      expect(unrecorded.stderr).toContain("No recorded answers for serve-development");
      expect(files()).toHaveLength(kept + 3);

      const live = await runAsync(root, ["claims", "check", "--dev", dev, "--json"]);
      expect(live.status, live.stderr).toBe(0);
      expect(JSON.parse(live.stdout).answers).toMatchObject({ recorded: true, unused: 3 });
      const pruned = await runAsync(root, ["claims", "prune", ...production, "--json"]);
      expect(pruned.status, pruned.stderr).toBe(0);
      expect(JSON.parse(pruned.stdout)).toEqual({
        removed: 3,
        environments: ["build-production", "serve-development"],
      });
      expect(files()).toHaveLength(kept);
      for (const args of [
        ["claims", "check", "--json"],
        ["claims", "check", "--dev", dev, "--json"],
      ]) {
        const replayed = await runAsync(root, args);
        expect(replayed.status, replayed.stderr).toBe(0);
        expect(JSON.parse(replayed.stdout)).toMatchObject({
          asked: 0,
          cached: 3,
          answers: { recorded: true, unused: 0 },
        });
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }, 180_000);

  it("carries answers over without credentials when a rule declares its scope", async () => {
    const root = app(true);
    graphConfig(root);
    const facts: Facts = { plan: { kind: "text", value: "Free", text: "Free" } };
    writeFileSync(join(root, "src/facts.ts"), `export const facts = ${JSON.stringify(facts)};`);
    await cache(root, 0.1, claims.model, facts);
    writeFileSync(
      join(root, "vite.config.ts"),
      readFileSync(join(root, "vite.config.ts"), "utf8")
        .replace("pagegraph({ origin:", 'pagegraph({ facts: "src/facts.ts", origin:')
        .replace("claims: {", "claims: { scopes: { unsupported: { facts: [] } },"),
    );
    // The offline gate never writes, so it reports the miss until claims check carries the answers.
    const gate = run(root, ["check", "--json"]);
    expect(gate.status).toBe(1);
    expect(gate.stderr).toContain("pagegraph claims check");
    const checked = run(root, ["claims", "check", "--json"]);
    expect(checked.status, checked.stderr).toBe(0);
    expect(JSON.parse(checked.stdout)).toMatchObject({
      asked: 0,
      cached: 3,
      answers: { recorded: true, unused: 3, carried: 3 },
    });
    expect(run(root, ["check", "--json"]).status).toBe(0);
  }, 90_000);
});
