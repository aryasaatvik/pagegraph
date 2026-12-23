import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { RouteNode } from "@tanstack/router-generator";
import { build } from "vite";
import { afterEach, describe, expect, it } from "vitest";

import {
  deriveRouteConfig,
  resolveOptions,
  seoRouteConfig,
  type SeoRouteConfigOptions,
} from "../../src/vite/route-config";

const page = (group: string, routePath: string): RouteNode =>
  ({
    filePath: `${group}/${routePath.slice(1).replace(/\/\$?/g, ".")}.tsx`,
    routePath: `/${group}${routePath}`,
  }) as unknown as RouteNode;

const exclusions = (routes: ReadonlyArray<string>, alwaysDisallow: ReadonlyArray<string> = []) =>
  deriveRouteConfig(
    routes.map((route) => page("(forms)", route)),
    resolveOptions({
      outputPath: "/unused",
      publicGroups: ["(forms)"],
      enforceCoverageIn: [],
      disallowGroups: ["(forms)"],
      alwaysDisallow,
    }),
  ).robotsExclusions;

describe("robotsExclusions", () => {
  it("keeps the trailing slash where a dynamic segment was stripped", () => {
    expect(exclusions(["/s/$formKey"])).toEqual(["/s/"]);
  });

  it("leaves static leaves unchanged", () => {
    expect(exclusions(["/signup", "/account/billing"])).toEqual(["/account/billing", "/signup"]);
  });

  it("keeps a static parent page beside its dynamic child", () => {
    expect(exclusions(["/invite", "/invite/$token"])).toEqual(["/invite", "/invite/"]);
  });

  it("collapses nested dynamic segments to the first one", () => {
    expect(exclusions(["/o/$org/p/$project"])).toEqual(["/o/"]);
  });

  it("treats splat and optional segments as dynamic", () => {
    expect(exclusions(["/files/$", "/docs/{-$version}/intro"])).toEqual(["/docs/", "/files/"]);
  });

  it("dedupes, sorts, and passes alwaysDisallow through verbatim", () => {
    expect(exclusions(["/s/$a", "/s/$b", "/b"], ["/api", "/z/"])).toEqual([
      "/api",
      "/b",
      "/s/",
      "/z/",
    ]);
  });

  it("fails loudly for a root-level dynamic route", () => {
    expect(() => exclusions(["/$slug"])).toThrow(/cannot be disallowed in robots\.txt/);
  });
});

describe("coverage gate", () => {
  const roots: Array<string> = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  const route = (id: string, options: string) =>
    `import { createFileRoute } from "@tanstack/react-router";\nexport const Route = createFileRoute("${id}")({ ${options} });\n`;
  const declared = 'staticData: { seo: { kind: "page" } }, component: () => null';

  /** Run a real `vite build` over a routes directory, by default enforcing `(marketing)`. */
  const buildRoutes = async (routes: Record<string, string>, options?: SeoRouteConfigOptions) => {
    const root = mkdtempSync(join(import.meta.dirname, "../fixtures/.tmp-coverage-"));
    roots.push(root);
    const files = {
      "src/entry.js": "export default 1;\n",
      "src/routes/__root.tsx":
        'import { createRootRoute } from "@tanstack/react-router";\nexport const Route = createRootRoute();\n',
      ...Object.fromEntries(
        Object.entries(routes).map(([file, code]) => [`src/routes/${file}`, code]),
      ),
    };
    for (const [file, code] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), code);
    }
    const outputPath = join(root, "src/route-config.ts");
    const result = build({
      root,
      configFile: false,
      logLevel: "silent",
      build: { rolldownOptions: { input: join(root, "src/entry.js") } },
      plugins: [
        seoRouteConfig(
          options ?? {
            outputPath,
            publicGroups: ["(marketing)", "(app)"],
            enforceCoverageIn: ["(marketing)"],
          },
        ),
      ],
    });
    return { result, outputPath };
  };

  it("fails the build and names every page that declares neither staticData nor head", async () => {
    const { result, outputPath } = await buildRoutes({
      "(marketing)/pricing.tsx": route("/(marketing)/pricing", declared),
      "(marketing)/about.tsx": route("/(marketing)/about", "component: () => null"),
      "(marketing)/blog/$slug.tsx": route("/(marketing)/blog/$slug", "component: () => null"),
    });
    const message = await result.then(
      () => "",
      (cause: unknown) => String(cause),
    );
    expect(message).toContain("2 page(s) declare neither staticData nor head");
    expect(message).toContain("(marketing)/about.tsx ((marketing) page)");
    expect(message).toContain("(marketing)/blog/$slug.tsx ((marketing) page)");
    expect(message).not.toContain("pricing.tsx");
    expect(existsSync(outputPath)).toBe(false);
  });

  it("accepts staticData or head, and ignores layouts, server routes and other groups", async () => {
    const { result, outputPath } = await buildRoutes({
      "(marketing)/route.tsx": route("/(marketing)", "component: () => null"),
      "(marketing)/pricing.tsx": route("/(marketing)/pricing", declared),
      "(marketing)/live.tsx": route("/(marketing)/live", "head: () => ({ meta: [] })"),
      "(marketing)/feed[.]xml.ts": route("/(marketing)/feed.xml", "server: { handlers: {} }"),
      "(app)/dashboard.tsx": route("/(app)/dashboard", "component: () => null"),
    });
    await result;
    expect(readFileSync(outputPath, "utf8")).toContain('"pricing"');
  });

  it('covers every page of a site without route groups when set to "all"', async () => {
    const options = { enforceCoverageIn: "all", exclude: ["dashboard/**"] } as const;
    const covered = {
      "index.tsx": route("/", declared),
      "_shell.tsx": route("/_shell", "component: () => null"),
      "_shell.about.tsx": route("/_shell/about", declared),
      // A layout: `/blog` renders its index route.
      "blog.tsx": route("/blog", "component: () => null"),
      "blog.index.tsx": route("/blog/", declared),
      "robots[.]txt.ts": route("/robots.txt", "server: { handlers: {} }"),
      "dashboard/settings.tsx": route("/dashboard/settings", "component: () => null"),
    };
    const { result, outputPath } = await buildRoutes(covered, options);
    await result;
    expect(existsSync(outputPath)).toBe(false);

    const { result: missing } = await buildRoutes(
      { ...covered, "pricing.tsx": route("/pricing", "component: () => null") },
      options,
    );
    await expect(missing).rejects.toThrow(
      /1 page\(s\) declare neither staticData nor head[\s\S]*\n {2}- pricing\.tsx/,
    );
  });
});
