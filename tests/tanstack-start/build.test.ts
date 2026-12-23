import { execFile, spawn, type ChildProcess } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Decision, DecisionModel } from "effect/ai";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { claimsInput, replayClaims } from "../../src/claims";
import type { PageDocument } from "../../src/markdown/document";
import { readMarkdownCapture } from "../../src/markdown/documents";
import { fact } from "../../src/markdown/facts";

const exec = promisify(execFile);
const packageRoot = resolve(import.meta.dirname, "../..");
const fixture = join(packageRoot, "tests/fixtures/markdown-start-app");
let root: string;
let production: ChildProcess | undefined;
let origin: string;
let node: string;

const claims = {
  model: "fixture-claims",
  rules: Decision.make({
    input: claimsInput,
    decisions: {
      unsupportedPromise: Decision.probability({
        instructions: "Does the section promise an unsupported capability?",
      }),
    },
  }),
};

async function checkFixtureClaims(directory: string, probability?: number) {
  const args =
    probability === undefined ? [] : ["--preload", join(directory, "stub-claims-fetch.ts")];
  return exec(
    "bun",
    [
      ...args,
      join(packageRoot, "src/cli/bin.ts"),
      "claims",
      "check",
      "--json",
      ...(probability === undefined ? [] : ["--refresh"]),
    ],
    {
      cwd: directory,
      env: {
        ...process.env,
        NODE_ENV: "production",
        PAGEGRAPH_FIXTURE_CLAIMS: "1",
        PAGEGRAPH_FIXTURE_PROBABILITY: String(probability),
        TYPESAFE_API_KEY: probability === undefined ? undefined : "fixture-key",
        OPENROUTER_API_KEY: undefined,
      },
      timeout: 30_000,
    },
  );
}

async function buildFixture(directory: string, claimsEnabled = false): Promise<void> {
  const result = await exec(node, [join(packageRoot, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: directory,
    env: {
      ...process.env,
      NODE_ENV: "production",
      CI: "1",
      CLOUDFLARE_ENV: "production",
      PAGEGRAPH_FIXTURE_CLAIMS: claimsEnabled ? "1" : undefined,
    },
    maxBuffer: 5_000_000,
    timeout: 90_000,
  }).catch((cause: unknown) => {
    if (cause instanceof Error && "stdout" in cause && "stderr" in cause)
      throw new Error(`${cause.message}\n${String(cause.stdout)}\n${String(cause.stderr)}`, {
        cause,
      });
    throw cause;
  });
  expect(result.stderr).not.toContain("No environment found in configuration");
  expect(result.stderr + result.stdout).not.toContain("SOURCEMAP_BROKEN");
}

async function nodeExecutable(): Promise<string> {
  if (!("bun" in process.versions)) return process.execPath;
  // `bun --bun vitest` puts a Bun-backed `node` shim first on PATH.
  const current = await realpath(process.execPath);
  for (const directory of (process.env.PATH ?? "").split(":")) {
    const candidate = join(directory, "node");
    const binary = await realpath(candidate).catch(() => undefined);
    if (binary === undefined || binary === current) continue;
    const { stdout } = await exec(candidate, [
      "-p",
      "JSON.stringify({ path: process.execPath, bun: Boolean(process.versions.bun) })",
    ]);
    const result: unknown = JSON.parse(stdout);
    if (
      typeof result === "object" &&
      result !== null &&
      "bun" in result &&
      result.bun === false &&
      "path" in result &&
      typeof result.path === "string"
    )
      return result.path;
  }
  throw new Error("The Cloudflare Start build fixture needs a Node executable on PATH");
}

async function startFixture(
  mode: "preview" | "dev" | "static",
): Promise<{ process: ChildProcess; origin: string }> {
  const child = spawn(node, [join(root, "serve.mjs"), mode], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: mode === "dev" ? "development" : "production",
      TSS_PRERENDERING: undefined,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Fixture ${mode} startup timed out\n${output}`)),
        30_000,
      );
      child.on("error", (cause) => {
        clearTimeout(timeout);
        reject(cause);
      });
      child.on("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Fixture ${mode} exited ${code}\n${output}`));
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      child.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const match = output.match(/PAGEGRAPH_FIXTURE_ORIGIN=(https?:\/\/[^\s]+)/);
        if (match?.[1] !== undefined) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
    });
    return { process: child, origin: url };
  } catch (cause) {
    await stopFixture(child);
    throw cause;
  }
}

async function stopFixture(child: ChildProcess | undefined): Promise<void> {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

beforeAll(async () => {
  // Test the shipped entries; a self-reference in the copied app resolves this package's exports.
  await exec("bun", ["run", "build"], { cwd: packageRoot, maxBuffer: 5_000_000 });
  root = await mkdtemp(join(packageRoot, "tests/.markdown-start-"));
  await cp(fixture, root, {
    recursive: true,
    filter: (file) =>
      !["dist", ".wrangler", "node_modules", "routeTree.gen.ts"].includes(basename(file)),
  });
  await mkdir(join(root, "node_modules"));
  await symlink(packageRoot, join(root, "node_modules/pagegraph"), "dir");
  // Cloudflare's prerender preview runs its HTTP bridge in Node; Bun's bridge stalls.
  node = await nodeExecutable();
  await buildFixture(root);
  const server = await startFixture("preview");
  production = server.process;
  origin = server.origin;
}, 120_000);

afterAll(async () => {
  await stopFixture(production);
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

describe("rendered markdown in a real Start Worker build", () => {
  it("preserves the capture Worker's resolved name and vars when preview selects production", async () => {
    const config = JSON.parse(
      await readFile(join(root, "dist/pagegraph_markdown_fixture_prerender/wrangler.json"), "utf8"),
    );
    expect(config.env.production.name).toBe(config.name);
    expect(config.env.production.vars).toEqual({ TSS_PRERENDERING: "true" });
    expect(config.env.production.main).toBe(config.main);
    expect(config.env.production.assets).toEqual(config.assets);
    expect(config.env.production).not.toHaveProperty("targetEnvironment");
    const server = JSON.parse(await readFile(join(root, "dist/server/wrangler.json"), "utf8"));
    expect(server.env).toBeUndefined();
  });

  it("requires committed passing claims answers during prerender without asking a model", async () => {
    const claimsRoot = await mkdtemp(join(packageRoot, "tests/.claims-start-"));
    try {
      await cp(fixture, claimsRoot, {
        recursive: true,
        filter: (file) =>
          !["dist", ".wrangler", "node_modules", "routeTree.gen.ts"].includes(basename(file)),
      });
      await mkdir(join(claimsRoot, "node_modules"));
      await symlink(packageRoot, join(claimsRoot, "node_modules/pagegraph"), "dir");

      await expect(buildFixture(claimsRoot, true)).rejects.toThrow(
        /\/.*hero.*unsupportedPromise[\s\S]*pagegraph claims check/,
      );

      const { documents, heads } = await readMarkdownCapture(claimsRoot, "https://example.com");
      const facts = { emails: fact.number(3000), runtime: fact.text("workerd") };
      const decide = vi.fn(() => Effect.die(new Error("Prerender replay must not ask the model")));
      const neverAsk = Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({ decide }));
      await expect(
        Effect.runPromise(
          replayClaims(claimsRoot, documents, heads, facts, claims).pipe(Effect.provide(neverAsk)),
        ),
      ).rejects.toThrow("pagegraph claims check");
      await expect(checkFixtureClaims(claimsRoot, 0.95)).rejects.toMatchObject({ code: 1 });
      await expect(
        Effect.runPromise(
          replayClaims(claimsRoot, documents, heads, facts, claims).pipe(Effect.provide(neverAsk)),
        ),
      ).rejects.toThrow("unsupportedPromise");
      await expect(buildFixture(claimsRoot, true)).rejects.toThrow(
        /\/.*hero.*unsupportedPromise[\s\S]*pagegraph claims check/,
      );

      const checked = await checkFixtureClaims(claimsRoot, 0.05);
      expect(JSON.parse(checked.stdout)).toMatchObject({
        pages: documents.length + heads.length,
        cached: 0,
        findings: [],
      });
      expect(JSON.parse(checked.stdout).asked).toBeGreaterThan(0);
      const replayed = await checkFixtureClaims(claimsRoot);
      expect(JSON.parse(replayed.stdout)).toMatchObject({
        asked: 0,
        cached: JSON.parse(checked.stdout).asked,
        findings: [],
      });
      await expect(
        Effect.runPromise(
          replayClaims(claimsRoot, documents, heads, facts, claims).pipe(Effect.provide(neverAsk)),
        ),
      ).resolves.toMatchObject({ asked: 0, findings: [] });
      expect(decide).not.toHaveBeenCalled();
      await expect(buildFixture(claimsRoot, true)).resolves.toBeUndefined();
    } finally {
      await rm(claimsRoot, { recursive: true, force: true });
    }
  }, 270_000);

  it("publishes rendered twins and keeps complete documents outside client assets", async () => {
    const twin = await readFile(join(root, "dist/client/index.md"), "utf8");
    expect(twin).toContain("# Email, in one call.");
    expect(twin).toContain("Start with 3,000 emails.");
    expect(twin).toContain("[Read more](https://example.com/plain)");
    expect(twin).toContain("Runtime: workerd.");
    expect(twin).toContain("The email arrives in the inbox.");
    expect(twin).not.toContain("Scroll to compare");
    expect(twin).not.toContain("Shared shell text");

    const document = JSON.parse(
      await readFile(join(root, ".pagegraph/documents/index.json"), "utf8"),
    ) as PageDocument;
    expect(document.path).toBe("/");
    expect(document.title).toBe("Mail for teams");
    expect(document.facts).toEqual(["emails", "runtime"]);
    expect(
      document.messages.some((message) => message.source.startsWith("src/routes/index.tsx:")),
    ).toBe(true);
    expect(
      document.messages.filter((message) => message.text === "Email, in one call."),
    ).toHaveLength(1);
    expect(document.messages.some((message) => message.audience === "humans")).toBe(true);

    for (const path of [
      "__pagegraph/markdown.json",
      "index.document.json",
      "plain.md",
      "guides/$slug.md",
    ])
      await expect(readFile(join(root, "dist/client", path))).rejects.toMatchObject({
        code: "ENOENT",
      });
    expect(JSON.parse(await readFile(join(root, ".pagegraph/heads.json"), "utf8"))).toEqual([
      { path: "/plain", title: "Plain page", description: "An ordinary HTML page." },
      { path: "/reference", title: "API reference", description: "Every endpoint." },
      { path: "/terms", title: "Terms of service", description: "What you agree to." },
    ]);
  });

  it("captures collection instances through their actual route loaders with forwarded context", async () => {
    for (const slug of ["email", "replies"]) {
      const document = JSON.parse(
        await readFile(join(root, `.pagegraph/documents/guides/${slug}.json`), "utf8"),
      ) as PageDocument;
      expect(document.path).toBe(`/guides/${slug}`);
      expect(document.title).toBe(`Guide: ${slug}`);
      expect(document.description).toBe(`Loaded ${slug}`);
      expect(document.messages.map((message) => message.text)).toEqual([
        "Start with 3,000 emails.",
      ]);
      expect(await readFile(join(root, `dist/client/guides/${slug}.md`), "utf8")).not.toContain(
        "Shared shell text",
      );
      const html = await fetch(new URL(`guides/${slug}`, origin)).then((response) =>
        response.text(),
      );
      expect(html).toContain(`data-slug="${slug}"`);
      expect(html).toContain("Shared shell text");
      expect(html).not.toContain("data-document-record");
    }
  });

  it("forwards ordinary prerenders and composes llms.txt from graph metadata", async () => {
    expect(await readFile(join(root, "dist/client/plain/index.html"), "utf8")).toContain(
      "Plain page",
    );
    const llms = await readFile(join(root, "dist/client/llms.txt"), "utf8");
    expect(llms).toContain("[Mail for teams](https://example.com/index.md): Send product email.");
    expect(llms).toContain("[Guide: email](https://example.com/guides/email.md): Loaded email");
    expect(llms).not.toContain("Plain page");
    expect(llms).not.toContain("$slug");
  });

  it("serves static twins and refuses private capture paths on the production Worker", async () => {
    const twin = await fetch(new URL("index.md", origin));
    expect(twin.status).toBe(200);
    expect(await twin.text()).toContain("Runtime: workerd.");
    for (const path of [
      "__pagegraph/markdown.json",
      "guides/email.document.json",
      "index.document.json",
    ]) {
      const response = await fetch(new URL(path, origin), {
        headers: { TSS_PRERENDERING: "true" },
      });
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("src/routes/");
    }
  });

  const ask = (path: string, accept: string, init: RequestInit = {}) =>
    fetch(new URL(path, origin), {
      ...init,
      headers: { ...init.headers, accept },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  const browser = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,*/*;q=0.8";
  const agent = "text/markdown, text/html, */*";

  it.each([
    ["a prerendered page with a captured twin", "/guides/email", "/guides/email.md"],
    ["the home page", "/", "/index.md"],
    ["a page and Markdown source rendered per request", "/reference", "/reference.md"],
    ["a prerendered page and Markdown source", "/terms", "/terms.md"],
    [
      "a page rendered per request with a captured twin",
      "/guides/caf%C3%A9",
      "/guides/caf%C3%A9.md",
    ],
  ])("negotiates %s at its own URL", async (_name, path, twin) => {
    const html = await ask(path, browser);
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(html.headers.get("vary")).toMatch(/\bAccept\b/);
    expect(html.headers.get("link")).toContain(`<${twin}>; rel="alternate"; type="text/markdown"`);
    expect(await html.text()).toMatch(/^<!DOCTYPE html>/);

    const markdown = await ask(path, agent);
    expect(markdown.status).toBe(200);
    expect(markdown.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(markdown.headers.get("vary")).toMatch(/\bAccept\b/);
    expect(markdown.headers.get("content-location")).toBe(twin);
    expect(markdown.headers.get("cache-control")).toBe("private, no-cache");
    expect(await markdown.text()).toBe(await (await ask(twin, "*/*")).text());

    const neither = await ask(path, "application/json");
    expect(neither.status).toBe(406);
    expect(neither.headers.get("vary")).toMatch(/\bAccept\b/);

    for (const [accept, status] of [
      [browser, 200],
      [agent, 200],
      ["application/json", 406],
    ] as const) {
      const head = await ask(path, accept, { method: "HEAD" });
      const full = await ask(path, accept);
      expect(head.status).toBe(status);
      for (const name of ["content-type", "vary", "link", "cache-control", "content-location"])
        expect(head.headers.get(name), name).toBe(full.headers.get(name));
      expect(await head.text()).toBe("");
    }
  });

  it("keeps the app's own Vary and caching on the HTML of a page rendered per request", async () => {
    const html = await ask("/reference", browser);
    expect(html.headers.get("vary")).toBe("Cookie, Accept");
    expect(html.headers.get("cache-control")).toBe("public, s-maxage=60");
  });

  it("revalidates each format against its own static file", async () => {
    const tag = async (accept: string) =>
      (await ask("/guides/email", accept)).headers.get("etag") ?? "";
    const [html, markdown] = [await tag(browser), await tag(agent)];
    expect(html).not.toBe(markdown);
    const revalidate = async (accept: string, etag: string) =>
      (await ask("/guides/email", accept, { headers: { "if-none-match": etag } })).status;
    expect(await revalidate(browser, html)).toBe(304);
    expect(await revalidate(agent, markdown)).toBe(304);
    expect(await revalidate(browser, markdown)).toBe(200);
    expect(await revalidate(agent, html)).toBe(200);
  });

  it("keeps a noindex page out of search in Markdown, and advertises twins in the head", async () => {
    expect((await ask("/terms", agent)).headers.get("x-robots-tag")).toBe("noindex");
    expect((await ask("/reference", agent)).headers.get("x-robots-tag")).toBeNull();
    expect(await (await ask("/reference", browser)).text()).toContain(
      '<link rel="alternate" type="text/markdown" href="/reference.md"/>',
    );
  });

  it("leaves redirects, missing pages, API routes and pages without a twin to the app", async () => {
    for (const accept of [browser, agent, "text/markdown"]) {
      const moved = await ask("/old-reference", accept);
      expect(moved.status).toBe(301);
      expect(moved.headers.get("location")).toBe("/reference");
      expect((await ask("/nowhere", accept)).status).toBe(404);
      expect(await (await ask("/api/status", accept)).json()).toEqual({ ok: true });
    }
    expect(await (await ask("/live", agent)).text()).toMatch(/^<!DOCTYPE html>/);
    const refused = await ask("/live", "text/markdown");
    expect(refused.status).toBe(406);
    expect(refused.headers.get("vary")).toMatch(/\bAccept\b/);
  });

  it("prerenders llms-full.txt from captured twins and Markdown sources", async () => {
    const full = await readFile(join(root, "dist/client/llms-full.txt"), "utf8");
    const twins = await Promise.all(
      ["guides/café", "guides/email", "guides/hello world", "guides/replies", "index"].map((name) =>
        readFile(join(root, `dist/client/${name}.md`), "utf8"),
      ),
    );
    expect(full).toBe(
      `${[...twins, "# API reference\n\nEvery endpoint."].map((twin) => twin.trim()).join("\n\n---\n\n")}\n`,
    );
  });

  it("serves encoded Unicode and space paths from decoded files in Vite and Cloudflare", async () => {
    const staticServer = await startFixture("static");
    try {
      for (const [decoded, encoded] of [
        ["café", "caf%C3%A9"],
        ["hello world", "hello%20world"],
      ]) {
        expect(
          JSON.parse(
            await readFile(join(root, `.pagegraph/documents/guides/${decoded}.json`), "utf8"),
          ).path,
        ).toBe(`/guides/${decoded}`);
        const markdown = await readFile(join(root, `dist/client/guides/${decoded}.md`), "utf8");
        for (const host of [origin, staticServer.origin]) {
          const response = await fetch(new URL(`guides/${encoded}.md`, host), {
            signal: AbortSignal.timeout(15_000),
          });
          expect(response.status).toBe(200);
          expect(await response.text()).toBe(markdown);
        }
      }
    } finally {
      await stopFixture(staticServer.process);
    }
  });

  it("negotiates and serves llms-full.txt from live captures in dev", async () => {
    const dev = await startFixture("dev");
    try {
      const askDev = (path: string, accept: string) =>
        fetch(new URL(path, dev.origin), {
          headers: { accept },
          signal: AbortSignal.timeout(15_000),
        });
      for (const path of ["guides/email", "reference"]) {
        const html = await askDev(path, browser);
        expect(html.headers.get("content-type")).toContain("text/html");
        expect(html.headers.get("vary")).toMatch(/\bAccept\b/);
        const markdown = await askDev(path, agent);
        expect(markdown.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
        expect(markdown.headers.get("vary")).toMatch(/\bAccept\b/);
      }
      expect(await (await askDev("llms-full.txt", "*/*")).text()).toBe(
        await readFile(join(root, "dist/client/llms-full.txt"), "utf8"),
      );
    } finally {
      await stopFixture(dev.process);
    }
  }, 30_000);

  it("serves isolated live captures in dev, strips credentials, and reports render failures", async () => {
    await cp(join(root, "negative/broken.tsx"), join(root, "src/routes/broken.tsx"));
    const dev = await startFixture("dev");
    try {
      const documents = await Promise.all(
        ["email", "replies", "email"].map(async (slug) => {
          const response = await fetch(
            new URL(`guides/${slug}.document.json?private=1`, dev.origin),
            {
              headers: {
                cookie: "session=private",
                authorization: "Bearer private",
                "accept-language": "fr",
                "user-agent": "Personalized crawler",
                "x-requester-identity": "private",
                "x-forwarded-host": "personalized.example",
              },
              signal: AbortSignal.timeout(15_000),
            },
          );
          expect(response.status).toBe(200);
          return (await response.json()) as PageDocument;
        }),
      );
      expect(documents.map((document) => document.title)).toEqual([
        "Guide: email",
        "Guide: replies",
        "Guide: email",
      ]);
      expect(documents[0]?.messages.map((message) => message.text)).toEqual([
        "Start with 3,000 emails.",
      ]);
      expect(documents[2]).toEqual(documents[0]);
      for (const [decoded, encoded] of [
        ["café", "caf%C3%A9"],
        ["hello world", "hello%20world"],
      ]) {
        for (const method of ["GET", "HEAD"]) {
          const twin = await fetch(new URL(`guides/${encoded}.md`, dev.origin), {
            method,
            signal: AbortSignal.timeout(15_000),
          });
          expect(twin.status).toBe(200);
          expect(await twin.text()).toBe(
            method === "HEAD"
              ? ""
              : await readFile(join(root, `dist/client/guides/${decoded}.md`), "utf8"),
          );
          const document = await fetch(new URL(`guides/${encoded}.document.json`, dev.origin), {
            method,
            signal: AbortSignal.timeout(15_000),
          });
          expect(document.status).toBe(200);
          if (method === "HEAD") expect(await document.text()).toBe("");
          else expect((await document.json()).path).toBe(`/guides/${decoded}`);
        }
      }
      const malformed = await fetch(new URL("guides/%ZZ.md", dev.origin), {
        signal: AbortSignal.timeout(15_000),
      });
      expect(malformed.status).toBe(400);
      expect(malformed.headers.get("x-pagegraph-error")).toBeNull();
      const twin = await fetch(new URL("index.md", dev.origin), {
        signal: AbortSignal.timeout(15_000),
      });
      expect(twin.status).toBe(200);
      expect(await twin.text()).toContain("Runtime: workerd.");
      for (const path of ["index.md", "guides/email.document.json"]) {
        const head = await fetch(new URL(path, dev.origin), {
          method: "HEAD",
          signal: AbortSignal.timeout(15_000),
        });
        expect(head.status).toBe(200);
        expect(await head.text()).toBe("");
      }
      const failed = await fetch(new URL("broken.document.json", dev.origin), {
        signal: AbortSignal.timeout(15_000),
      });
      expect(failed.status).toBe(500);
      expect(decodeURIComponent(failed.headers.get("x-pagegraph-error") ?? "")).toContain(
        "Intentional fixture render failure",
      );
      const failedHead = await fetch(new URL("broken.document.json", dev.origin), {
        method: "HEAD",
        signal: AbortSignal.timeout(15_000),
      });
      expect(failedHead.status).toBe(500);
      expect(await failedHead.text()).toBe("");
      expect(decodeURIComponent(failedHead.headers.get("x-pagegraph-error") ?? "")).toContain(
        "Intentional fixture render failure",
      );
    } finally {
      await stopFixture(dev.process);
    }
  }, 60_000);
  it("fails the build when rendered pages declare metadata only in head()", async () => {
    await rm(join(root, "src/routes/broken.tsx"), { force: true });
    await cp(
      join(root, "negative/missing-graph-head.tsx"),
      join(root, "src/routes/missing-graph-head.tsx"),
    );
    let failure: unknown;
    try {
      await exec(node, [join(packageRoot, "node_modules/vite/bin/vite.js"), "build"], {
        cwd: root,
        env: { ...process.env, NODE_ENV: "production", CI: "1" },
        maxBuffer: 5_000_000,
        timeout: 90_000,
      });
    } catch (cause) {
      failure = cause;
    }
    expect(failure).toBeInstanceOf(Error);
    if (
      typeof failure !== "object" ||
      failure === null ||
      !("stdout" in failure) ||
      !("stderr" in failure)
    )
      throw new Error("Expected a failed Vite build with capture diagnostics");
    expect(String(failure.stdout) + String(failure.stderr)).toContain(
      "Markdown page /missing-graph-head must declare a graph head with title and description for llms.txt",
    );
  }, 120_000);
});
