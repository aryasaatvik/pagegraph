import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createBuilder, createServer, type RunnableDevEnvironment } from "vite";
import { afterAll, describe, expect, it, vi } from "vitest";

import { renderRobots } from "../../src/core/projections";
import { pageHeads } from "../../src/core/page-heads";
import { evaluateAppGraph, tanstackStartGraph } from "../../src/tanstack-start/load";

const fixture = fileURLToPath(new URL("../fixtures/tanstack-start-app", import.meta.url));

/** A sibling copy of the fixture, so its relative imports and node_modules resolve the same way. */
const withFixtureCopy = async (
  edit: (root: string) => void,
  run: (root: string) => Promise<void>,
) => {
  const root = mkdtempSync(join(fixture, "..", ".tmp-start-"));
  try {
    cpSync(fixture, root, { recursive: true });
    edit(root);
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

describe("evaluateAppGraph", () => {
  it("loads the plugin's preview identity and renders the same robots posture", async () => {
    const loaded = await tanstackStartGraph({ root: fixture, command: "serve" })();
    try {
      expect(loaded.site).toEqual({
        origin: "http://localhost:5173",
        indexable: false,
        robots: { disallow: ["/app"], contentSignal: "search=yes", directives: undefined },
      });
      expect(renderRobots(loaded.graph, { ...loaded.site, ...loaded.site.robots })).toBe(
        "User-agent: *\nDisallow: /\n",
      );
    } finally {
      await loaded.dispose();
    }
  });

  it("lets crawlers read a preview's noindex when asked, without listing a sitemap", async () => {
    await withFixtureCopy(
      (root) => {
        const config = join(root, "vite.config.ts");
        writeFileSync(
          config,
          readFileSync(config, "utf8").replace(
            'robots: { disallow: ["/app"],',
            'robots: { disallow: ["/app"], crawlWhenNotIndexable: true,',
          ),
        );
      },
      async (root) => {
        const robots = async (command: "serve" | "build") => {
          const { graph, site } = await tanstackStartGraph({ root, command })();
          return renderRobots(graph, { ...site, ...site.robots });
        };
        expect(await robots("serve")).toBe("User-agent: *\nAllow: /\nDisallow: /app\n");
        // An indexable build is unaffected.
        expect(await robots("build")).toContain("Sitemap: https://example.com/sitemap.xml");
      },
    );
  });

  it("uses built site identity and defaults indexability to true when omitted", async () => {
    await withFixtureCopy(
      (root) => {
        const config = join(root, "vite.config.ts");
        writeFileSync(
          config,
          readFileSync(config, "utf8")
            .replace('      indexable: command === "build",\n', "")
            .replace(
              'JSON.stringify("Example")',
              'JSON.stringify(command === "build" ? "Built" : "Dev")',
            ),
        );
      },
      async (root) => {
        const loaded = await tanstackStartGraph({ root })();
        try {
          expect(loaded.site.origin).toBe("https://example.com");
          expect(loaded.site.indexable).toBe(true);
          expect(loaded.graph.nodes.get("/")?.head?.title).toBe("Built — home");
          const robots = renderRobots(loaded.graph, { ...loaded.site, ...loaded.site.robots });
          expect(robots).toContain("Sitemap: https://example.com/sitemap.xml");
          expect(robots).toContain("Disallow: /app");
        } finally {
          await loaded.dispose();
        }
      },
    );
  });

  it("builds the graph from route declarations and collections in the app's Vite pipeline", async () => {
    const { graph, site } = await evaluateAppGraph({ root: fixture });

    // `define` and aliases apply: the home head reads a build constant through `@/seo`.
    expect(graph.nodes.get("/")?.head).toEqual({
      title: "Example — home",
      description: "The home page.",
      faqs: undefined,
      image: {
        url: "http://localhost:5173/og/default.png",
        width: 1200,
        height: 630,
        alt: "Example — home",
      },
    });
    expect(graph.nodes.get("/pricing")?.head?.faqs).toEqual([
      { question: "Is there a free plan?", answer: "Yes." },
    ]);
    // Instances take their route's title template; the collection's related links become edges.
    expect(graph.nodes.get("/blog/first")?.head?.title).toBe("First post | Example Blog");
    expect(graph.edges).toContainEqual({ from: "/blog/first", to: "/pricing", type: "related" });
    expect(graph.edges).toContainEqual({ from: "/pricing", to: "/", type: "crumb-parent" });
    // Pathless layouts and route groups without a layout file contribute no URL segment.
    expect(graph.nodes.has("/help")).toBe(true);
    expect(graph.nodes.has("/terms")).toBe(true);
    // The excluded app route never evaluates (it imports a Worker-only module).
    expect(graph.nodes.has("/app-only")).toBe(false);
    // Serve-mode evaluation: the config's `command` branch describes the local host.
    expect(site).toEqual({
      origin: "http://localhost:5173",
      indexable: false,
      robots: { disallow: ["/app"], contentSignal: "search=yes", directives: undefined },
    });
    expect(pageHeads(graph).map((head) => head.path)).toEqual([
      "/",
      "/pricing",
      "/help",
      "/terms",
      "/blog/second",
      "/blog/first",
    ]);
  });

  it.each(["build", "serve"] as const)(
    "loads a route that imports stylesheets and assets on a %s evaluation",
    async (command) => {
      await withFixtureCopy(
        (root) => {
          writeFileSync(join(root, "src/styles.css"), "body { color: red; }\n");
          writeFileSync(join(root, "src/card.module.css"), ".card { color: blue; }\n");
          writeFileSync(join(root, "src/mark.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
          const route = join(root, "src/routes/__root.tsx");
          writeFileSync(
            route,
            `import stylesheet from "../styles.css?url";
import inlined from "../styles.css?inline";
import card from "../card.module.css";
import "../styles.css";
import mark from "../mark.svg";
import source from "../mark.svg?raw";
import script from "../seo.ts?url";
if ([stylesheet, inlined, card.card, mark, source, script].some((value) => typeof value !== "string"))
  throw new Error("an asset import did not resolve");
${readFileSync(route, "utf8")}`,
          );
        },
        async (root) => {
          const loaded = await tanstackStartGraph({ root, command })();
          expect(loaded.graph.nodes.has("/terms")).toBe(true);
        },
      );
    },
  );

  it("defaults NODE_ENV as Vite does for the command, for the config file and the routes", async () => {
    vi.stubEnv("NODE_ENV", undefined);
    try {
      await withFixtureCopy(
        (root) => {
          const config = join(root, "vite.config.ts");
          writeFileSync(
            config,
            readFileSync(config, "utf8").replace(
              'indexable: command === "build"',
              'indexable: process.env.NODE_ENV === "production"',
            ),
          );
          const collections = join(root, "src/collections.ts");
          writeFileSync(
            collections,
            `${readFileSync(collections, "utf8")}\nif (import.meta.env.PROD !== (process.env.NODE_ENV === "production")) throw new Error("PROD disagrees with NODE_ENV");\n`,
          );
        },
        async (root) => {
          for (const command of ["build", "serve"] as const) {
            vi.stubEnv("NODE_ENV", undefined);
            // oxlint-disable-next-line no-await-in-loop -- Both loads read one process.env.
            const { site } = await tanstackStartGraph({ root, command })();
            expect(site.indexable).toBe(command === "build");
          }
        },
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // `test:artifact` covers `@cloudflare/vite-plugin` itself, whose config file only loads on Node.
  it("leaves a finished build alone when a plugin clears the output of a new one", async () => {
    await withFixtureCopy(
      (root) => {
        const config = join(root, "vite.config.ts");
        writeFileSync(
          config,
          `import { rmSync, writeFileSync } from "node:fs";\n${readFileSync(config, "utf8").replace(
            "plugins: [",
            `plugins: [{
        name: "clears-output-for-a-build",
        configResolved(config) {
          if (config.command === "build") rmSync(new URL("./dist", import.meta.url), { recursive: true, force: true });
        },
        buildStart() {
          if (this.environment.config.command === "build") writeFileSync(new URL("./dist-started", import.meta.url), "");
        },
      },`,
          )}`,
        );
      },
      async (root) => {
        const builder = await createBuilder({
          root,
          configFile: join(root, "vite.config.ts"),
          logLevel: "error",
        });
        await builder.buildApp();
        const files = () =>
          readdirSync(root, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => join(entry.parentPath, entry.name))
            .filter((file) => !file.startsWith(join(root, "node_modules")))
            .map((file) => `${file.slice(root.length + 1)} ${statSync(file).mtimeMs}`)
            .sort();
        rmSync(join(root, "dist-started"));
        const built = files();
        expect(built.some((file) => file.startsWith("dist/"))).toBe(true);

        const loaded = await tanstackStartGraph({ root })();
        expect(loaded.site.origin).toBe("https://example.com");
        expect(files()).toEqual(built);
      },
    );
  }, 60_000);

  it("names a route that cannot evaluate and how to exclude it", async () => {
    await withFixtureCopy(
      (root) => {
        const config = join(root, "vite.config.ts");
        writeFileSync(
          config,
          readFileSync(config, "utf8").replace('exclude: ["app-only.tsx"],', ""),
        );
      },
      async (root) => {
        await expect(evaluateAppGraph({ root })).rejects.toThrow(
          /could not evaluate src\/routes\/app-only\.tsx[\s\S]*add "app-only\.tsx" to pagegraph\(\{ exclude \}\)/,
        );
      },
    );
  });
});

describe("pagegraph() in a build", () => {
  it("evaluates with the build's config and inlines the graph into the server output", async () => {
    await withFixtureCopy(
      () => {},
      async (root) => {
        const builder = await createBuilder({
          root,
          configFile: join(root, "vite.config.ts"),
          logLevel: "error",
        });
        await builder.buildApp();
        const server = (await import(
          pathToFileURL(join(root, "dist/server/server-entry.js")).href
        )) as {
          robotsTxt: () => Response;
          sitemapXml: () => Response;
        };
        const robots = await server.robotsTxt().text();
        expect(robots).toContain("Sitemap: https://example.com/sitemap.xml");
        expect(robots).toContain("Disallow: /app");
        const sitemap = await server.sitemapXml().text();
        expect(sitemap.match(/<loc>/g)).toHaveLength(6);
        expect(sitemap).toContain("<loc>https://example.com/help</loc>");
      },
    );
  });

  it("names a route that cannot evaluate in the built graph environment", async () => {
    await withFixtureCopy(
      (root) => {
        const config = join(root, "vite.config.ts");
        writeFileSync(
          config,
          readFileSync(config, "utf8").replace('exclude: ["app-only.tsx"],', ""),
        );
      },
      async (root) => {
        const builder = await createBuilder({
          root,
          configFile: join(root, "vite.config.ts"),
          logLevel: "silent",
        });
        await expect(builder.buildApp()).rejects.toThrow(
          /could not evaluate src\/routes\/app-only\.tsx/,
        );
      },
    );
  });
});

describe("pagegraph() in dev", async () => {
  const server = await createServer({
    root: fixture,
    configFile: join(fixture, "vite.config.ts"),
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  afterAll(() => server.close());
  const ssr = server.environments.ssr as RunnableDevEnvironment;

  it("serves the graph to the server runtime through the virtual module", async () => {
    const runtime = await ssr.runner.import("/src/server-entry.ts");
    const request = new Request("http://localhost:5173/sitemap.xml");
    const sitemap = await (runtime["sitemapXml"] as (context: { request: Request }) => Response)({
      request,
    }).text();
    expect(sitemap.match(/<loc>/g)).toHaveLength(6);
    // Collection order is preserved after the route entries.
    expect(sitemap.indexOf("/blog/second")).toBeLessThan(sitemap.indexOf("/blog/first"));
    // A non-indexable host disallows everything.
    const robots = await (runtime["robotsTxt"] as () => Response)().text();
    expect(robots).toBe("User-agent: *\nDisallow: /\n");
  });

  it("keeps pages and the markdown capture on one copy of pagegraph's module state", () => {
    expect(ssr.config.optimizeDeps.exclude).toEqual(
      expect.arrayContaining(["pagegraph", "pagegraph/react", "pagegraph/tanstack-start/markdown"]),
    );
  });
});

describe("pagegraph() dev refresh", () => {
  it("re-evaluates after a route change reaches the graph environment", async () => {
    await withFixtureCopy(
      () => {},
      async (root) => {
        const server = await createServer({
          root,
          configFile: join(root, "vite.config.ts"),
          logLevel: "error",
          // HMR processing runs hotUpdate hooks; no websocket is needed for that.
          server: { middlewareMode: true, ws: false },
        });
        try {
          const ssr = server.environments.ssr as RunnableDevEnvironment;
          const title = async () => {
            ssr.runner.clearCache();
            const runtime = await ssr.runner.import("/src/server-entry.ts");
            return (
              runtime["seoGraph"] as () => { nodes: Map<string, { head?: { title: string } }> }
            )().nodes.get("/pricing")?.head?.title;
          };
          expect(await title()).toBe("Pricing | Example");

          const file = join(root, "src/routes/(marketing)/pricing.tsx");
          writeFileSync(
            file,
            readFileSync(file, "utf8").replace("Pricing | Example", "Plans | Example"),
          );
          await expect.poll(title, { timeout: 5000 }).toBe("Plans | Example");
        } finally {
          await server.close();
        }
      },
    );
  }, 20_000);

  it("adds and removes a page when a content file the collections glob appears and goes", async () => {
    const post = (title: string) =>
      `export default { url: "/blog/${title}", title: "${title}", description: "A post." };\n`;
    await withFixtureCopy(
      (root) => {
        writeFileSync(join(root, "src/content/one.post.ts"), post("one"));
        writeFileSync(
          join(root, "src/collections.ts"),
          `import { contentCollection } from "../../../../src/core/index";
const posts = import.meta.glob("./content/*.post.ts", { eager: true, import: "default" });
export const collections = () => [
  contentCollection({ route: "/blog/$slug", source: "blog", pages: Object.values(posts), entry: (post) => post }),
];
`,
        );
      },
      async (root) => {
        const server = await createServer({
          root,
          configFile: join(root, "vite.config.ts"),
          logLevel: "error",
          server: { middlewareMode: true, ws: false },
        });
        try {
          const ssr = server.environments.ssr as RunnableDevEnvironment;
          const blogPages = async () => {
            ssr.runner.clearCache();
            const runtime = await ssr.runner.import("/src/server-entry.ts");
            const { nodes } = (runtime["seoGraph"] as () => { nodes: Map<string, unknown> })();
            return [...nodes.keys()].filter((path) => /^\/blog\/[a-z]/.test(path)).sort();
          };
          expect(await blogPages()).toEqual(["/blog/one"]);
          const added = join(root, "src/content/two.post.ts");
          writeFileSync(added, post("two"));
          await expect.poll(blogPages, { timeout: 10_000 }).toEqual(["/blog/one", "/blog/two"]);
          rmSync(added);
          await expect.poll(blogPages, { timeout: 10_000 }).toEqual(["/blog/one"]);
        } finally {
          await server.close();
        }
      },
    );
  }, 60_000);
});

describe("pagegraph Markdown runtime configuration", () => {
  it("evaluates facts in the graph environment and ships canonical Markdown options in dev and build", async () => {
    await withFixtureCopy(
      (root) => {
        const config = join(root, "vite.config.ts");
        writeFileSync(
          config,
          readFileSync(config, "utf8").replace(
            'collections: "src/collections.ts",',
            'collections: "src/collections.ts", markdown: { origin: "https://canonical.example.com" }, facts: "src/facts.ts",',
          ),
        );
        writeFileSync(
          join(root, "src/fact-value.ts"),
          "export const brand = import.meta.env.VITE_BRAND;",
        );
        writeFileSync(
          join(root, "src/facts.ts"),
          'import { brand } from "@/fact-value"; export const facts = { brand: { kind: "text", value: brand, text: brand } };',
        );
        const entry = join(root, "src/server-entry.ts");
        writeFileSync(
          entry,
          `${readFileSync(entry, "utf8")}\nexport { markdown, facts } from "virtual:pagegraph/runtime";\n`,
        );
      },
      async (root) => {
        const server = await createServer({
          root,
          configFile: join(root, "vite.config.ts"),
          logLevel: "error",
          server: { middlewareMode: true, hmr: false, watch: null },
        });
        try {
          const environment = server.environments.ssr as RunnableDevEnvironment;
          const runtime = await environment.runner.import("/src/server-entry.ts");
          expect(runtime.markdown).toEqual({ origin: "https://canonical.example.com" });
          expect(runtime.facts).toEqual({
            brand: { kind: "text", value: "Example", text: "Example" },
          });
          const graphEnvironment = server.environments.pagegraph as RunnableDevEnvironment;
          const stub = await graphEnvironment.runner.import("virtual:pagegraph/runtime");
          expect(stub.markdown).toBeNull();
          expect(stub.facts).toBeUndefined();
        } finally {
          await server.close();
        }
        const builder = await createBuilder({
          root,
          configFile: join(root, "vite.config.ts"),
          logLevel: "error",
        });
        await builder.buildApp();
        const built = await import(pathToFileURL(join(root, "dist/server/server-entry.js")).href);
        expect(built.markdown).toEqual({ origin: "https://canonical.example.com" });
        expect(built.facts).toEqual({ brand: { kind: "text", value: "Example", text: "Example" } });
      },
    );
  });
});
