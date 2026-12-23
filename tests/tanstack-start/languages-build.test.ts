import { execFile, spawn, type ChildProcess } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decodeLocale, encodeLocale } from "../../src/languages/locale-file";

const exec = promisify(execFile);
const packageRoot = resolve(import.meta.dirname, "../..");
let root: string;
/** What the build printed before the live language was translated. */
let failure: string;
let output: string;
let preview: ChildProcess | undefined;
let origin: string;

const translations: Record<string, string> = {
  Plans: "Planes",
  "API reference": "Referencia de la API",
  "What plans cost.": "Lo que cuestan los planes.",
  "Hello, {name}. You have {count, plural, one {# icon} other {# icons}}.":
    "Hola, {name}. Tienes {count, plural, one {# icono} other {# iconos}}.",
  "Broken {name}": "Roto",
};
const german: Record<string, string> = {
  "Shared shell text": "Gemeinsamer Text",
  Tours: "Touren",
  "Where to go.": "Wohin es geht.",
  "Can I cancel?": "Kann ich stornieren?",
  "Yes, up to {fact:emails} times.": "Ja, bis zu {fact:emails}-mal.",
  "Yes, any time.": "Ja, jederzeit.",
  "Hello, {name}. You have {count, plural, one {# seat} other {# seats}}.":
    "Hallo, {name}. Sie haben {count, plural, one {# Platz} other {# Plätze}}.",
  "Read the <0>reference</0>.": "Lesen Sie die <0>Referenz</0>.",
  "See <0>all tours</0>.": "Alle <0>Touren</0> ansehen.",
};

const page = `import { createFileRoute } from "@tanstack/react-router";
import { DocumentProvider, Plural, Section, T, Title, Var, translator } from "pagegraph/react";

export const Route = createFileRoute("/plans")({
  staticData: { markdown: "rendered", seo: { kind: "page", sitemap: { priority: 1, changeFrequency: "weekly" }, head: { title: "Plans", description: "What plans cost." } } },
  head: ({ match }) => {
    const t = translator(match);
    return { meta: [{ title: t("Plans") }, { name: "description", content: t("What plans cost.") }] };
  },
  component: () => (
    <DocumentProvider>
      <Section kind="hero" id="hero">
        <h1><Title>Plans</Title></h1>
        <p id="hello"><T>Hello, <Var name="name">Ada</Var>. You have <Plural name="count" value={2} one="# icon" other="# icons" />.</T></p>
        <p id="broken"><T>Broken <Var name="name">Ada</Var></T></p>
        <p id="missing"><T>Not translated yet</T></p>
      </Section>
    </DocumentProvider>
  ),
});
`;

/** A page with the head `createSeo` renders, published in German. */
const tours = `import { createFileRoute } from "@tanstack/react-router";
import { DocumentProvider, Fact, Plural, Section, T, Title, Var } from "pagegraph/react";

import { seo } from "../seo";

export const Route = createFileRoute("/tours")({
  staticData: { markdown: "rendered", seo: { kind: "page", sitemap: { priority: 1, changeFrequency: "weekly" }, head: { title: "Tours", description: "Where to go.", faqs: [{ question: "Can I cancel?", answer: "Yes, any time." }] } } },
  head: seo.head,
  component: () => (
    <DocumentProvider>
      <Section kind="hero" id="hero">
        <h1><Title>Tours</Title></h1>
        <p id="hello"><T>Hello, <Var name="name">Ada</Var>. You have <Plural name="count" value={2} one="# seat" other="# seats" />.</T></p>
        <p id="fact"><T>Yes, up to <Fact id="emails" /> times.</T></p>
        <p id="plain"><T>Read the <a href="/reference">reference</a>.</T></p>
        <p id="self"><T>See <a href="/tours">all tours</a>.</T></p>
      </Section>
    </DocumentProvider>
  ),
});
`;

const fill = async (
  language: string,
  texts: Record<string, string>,
  isReviewed = true,
): Promise<void> => {
  const file = join(root, `pagegraph/locales/${language}.json`);
  const locale = decodeLocale(await readFile(file, "utf8"));
  const messages = Object.fromEntries(
    Object.entries(locale.messages).map(([id, message]) => [
      id,
      {
        ...message,
        translation: texts[message.source] ?? "",
        reviewed: isReviewed ? (texts[message.source] ?? "") : "",
      },
    ]),
  );
  await writeFile(file, encodeLocale({ ...locale, messages }));
};

const start = async (mode: "preview" | "dev") => {
  const child = spawn(await node(), [join(root, "serve.mjs"), mode], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: mode === "dev" ? "development" : "production",
      TSS_PRERENDERING: undefined,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const url = await new Promise<string>((resolve, reject) => {
    child.on("exit", (code) => reject(new Error(`${mode} exited ${code}`)));
    child.stdout.on("data", (chunk: Buffer) => {
      const found = /PAGEGRAPH_FIXTURE_ORIGIN=(\S+?)\/?\s/.exec(chunk.toString())?.[1];
      if (found !== undefined) resolve(found);
    });
  });
  return { child, url };
};
const stop = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await exited;
};

const node = async (): Promise<string> => {
  // `bun --bun vitest` puts a Bun-backed `node` first on PATH.
  for (const directory of (process.env.PATH ?? "").split(":")) {
    const candidate = join(directory, "node");
    const probe = await exec(candidate, ["-p", "Boolean(process.versions.bun)"]).catch(() => null);
    if (probe?.stdout.trim() === "false") return candidate;
  }
  throw new Error("The Cloudflare Start build needs a Node executable on PATH");
};

const edit = async (file: string, change: (source: string) => string): Promise<void> => {
  const path = join(root, file);
  const before = await readFile(path, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`The fixture edit to ${file} changed nothing`);
  await writeFile(path, after);
};

const build = async (): Promise<string> => {
  const { stdout, stderr } = await exec(
    await node(),
    [join(packageRoot, "node_modules/vite/bin/vite.js"), "build"],
    {
      cwd: root,
      env: { ...process.env, NODE_ENV: "production", CI: "1" },
      maxBuffer: 5_000_000,
      timeout: 90_000,
    },
  );
  return stdout + stderr;
};

beforeAll(async () => {
  root = await mkdtemp(join(packageRoot, "tests/.markdown-start-"));
  await cp(join(packageRoot, "tests/fixtures/markdown-start-app"), root, {
    recursive: true,
    filter: (file) =>
      !["dist", ".wrangler", "node_modules", "routeTree.gen.ts"].includes(basename(file)),
  });
  // A build of its own: build.test.ts replaces the package's `dist` while this app may load it.
  const installed = join(root, "node_modules/pagegraph");
  await mkdir(installed, { recursive: true });
  await cp(join(packageRoot, "package.json"), join(installed, "package.json"));
  await exec("bun", ["run", "build", "--out-dir", join(installed, "dist")], {
    cwd: packageRoot,
    maxBuffer: 5_000_000,
  });
  await writeFile(join(root, "src/routes/plans.tsx"), page);
  await writeFile(join(root, "src/routes/tours.tsx"), tours);
  await writeFile(
    join(root, "src/routes/sitemap[.]xml.ts"),
    `import { createFileRoute } from "@tanstack/react-router";
import { sitemapXml } from "pagegraph/tanstack-start/server";

export const Route = createFileRoute("/sitemap.xml")({ server: { handlers: { GET: sitemapXml } } });
`,
  );
  await edit("vite.config.ts", (source) =>
    source
      .replace(
        'facts: "src/facts.ts",',
        `facts: "src/facts.ts",
  languages: {
    default: "en",
    es: { status: "draft", pages: ["/plans", "/reference", "/tours"] },
    de: { status: "live", pages: ["/plans", "/tours"] },
  },`,
      )
      .replace('"/terms*"]', '"/terms*", "/tours", "/de/*"]'),
  );
  await edit("src/routes/__root.tsx", (source) =>
    source
      .replace("import { T }", "import { T, useLanguage }")
      .replace("component: () => (\n", "component: Root,\n});\n\nfunction Root() {\n  return (\n")
      .replace('lang="en"', "lang={useLanguage()}")
      .replace("  ),\n});", "  );\n}"),
  );
  await edit("src/router.tsx", (source) =>
    source
      .replace(
        "import { routeTree }",
        'import { localizeRouter } from "pagegraph/tanstack-start/languages";\n\nimport { routeTree }',
      )
      .replace("createRouter({ routeTree })", "localizeRouter(createRouter({ routeTree }))"),
  );
  await edit("src/server.ts", (source) =>
    source
      .replace(
        "const server = withMarkdown(handler, { assets: env.ASSETS });",
        "const server = withLanguages(withMarkdown(handler, { assets: env.ASSETS }));",
      )
      .replace(
        "\ndeclare module",
        'import { withLanguages } from "pagegraph/tanstack-start/languages/server";\n\ndeclare module',
      ),
  );

  // The first build writes the language file; the author fills it in and builds again.
  failure = await build().then(
    () => "",
    (cause: { stdout: string; stderr: string }) => cause.stdout + cause.stderr,
  );
  await fill("es", translations);
  await fill("de", german);
  await edit("vite.config.ts", (source) =>
    source.replace('pages: ["/plans", "/tours"]', 'pages: ["/tours"]'),
  );
  output = await build();
  ({ child: preview, url: origin } = await start("preview"));
}, 240_000);

afterAll(async () => {
  if (preview !== undefined) await stop(preview);
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

describe("languages in a real Start Worker build", () => {
  it("serves a translated page and shows English for missing and invalid messages", async () => {
    const response = await fetch(`${origin}/es/plans`);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    const html = (await response.text()).replaceAll("<!-- -->", "");
    expect(html).toContain("<title>Planes</title>");
    // The page builds its own head, so the root adds the draft's policy.
    expect(html).toContain('<meta name="robots" content="noindex"/>');
    expect(html).toContain('<p id="hello">Hola, Ada. Tienes 2 iconos.</p>');
    expect(html).toContain('<p id="broken">Broken Ada</p>');
    expect(html).toContain('<p id="missing">Not translated yet</p>');
  });

  it("tells the author what is missing and what is broken", () => {
    expect(output).toContain("pagegraph/locales/es.json");
    expect(output).toContain('"Not translated yet" (/plans): no translation');
    expect(output).toContain(
      '"Broken {name}" (/plans): invalid translation: expected placeholders {name}, found none',
    );
  });

  it("keeps drafts out of English pages, Markdown twins and llms.txt", async () => {
    const html = await fetch(`${origin}/plans`).then((response) => response.text());
    expect(html).toContain("Hello, ");
    expect(html).not.toMatch(/Planes|Hola|noindex/);
    const twin = await readFile(join(root, "dist/client/plans.md"), "utf8");
    expect(twin).toContain("Hello, Ada. You have 2 icons.");
    expect(await readFile(join(root, "dist/client/llms.txt"), "utf8")).not.toContain("/es/");
    const untranslated = await fetch(`${origin}/es/plain`, { redirect: "manual" });
    expect(untranslated.headers.get("location")).toBe("/plain");
    expect((await fetch(`${origin}/__pagegraph/languages.json`)).status).toBe(404);
  });

  const get = (path: string, accept: string) =>
    fetch(`${origin}${path}`, { headers: { accept }, redirect: "manual" });

  it("still negotiates Markdown for the English page inside withLanguages", async () => {
    for (const [path, text] of [
      ["/plans", "Hello, Ada. You have 2 icons."],
      ["/reference", "reference"],
    ] as const) {
      const twin = await get(path, "text/markdown");
      expect(twin.status).toBe(200);
      expect(twin.headers.get("content-type")).toContain("text/markdown");
      expect(twin.headers.get("content-location")).toBe(`${path}.md`);
      expect(twin.headers.has("x-robots-tag")).toBe(false);
      expect(await twin.text()).toContain(text);
    }
  });

  it.each(["/es/plans", "/es/reference"])(
    "never answers %s with the English twin",
    async (path) => {
      const refused = await get(path, "text/markdown");
      expect(refused.status).toBe(406);
      expect(refused.headers.get("content-type")).not.toContain("markdown");
      expect(refused.headers.has("content-location")).toBe(false);
      expect(refused.headers.get("vary")?.toLowerCase()).toContain("accept");
      expect(refused.headers.get("x-robots-tag")).toBe("noindex");

      // A client that also takes HTML gets the Spanish page.
      for (const accept of ["text/markdown, text/html;q=0.5", "text/markdown, */*;q=0.1"]) {
        const page = await get(path, accept);
        expect(page.status).toBe(200);
        expect(page.headers.get("content-type")).toContain("text/html");
        expect(await page.text()).toMatch(/<title>(Planes|Referencia de la API)<\/title>/);
      }
      const twin = await get(`${path}.md`, "text/markdown");
      expect(twin.status).toBe(307);
      expect(twin.headers.get("location")).toBe(`${path.slice(3)}.md`);
    },
  );

  it("fails a live build, naming each untranslated message and page", () => {
    expect(failure).toContain('"de" is live, but its pages are not ready');
    expect(failure).toContain('"Tours" (/tours): no translation');
    expect(failure).toContain('"Not translated yet" (/plans): no translation');
    expect(failure).toContain("/plans: its head does not link to its other languages");
  });

  it("publishes the live page to search engines with every version but the draft", async () => {
    const [english, live] = await Promise.all(
      ["/tours", "/de/tours"].map(async (path) => {
        const response = await get(path, "text/html");
        expect(response.status).toBe(200);
        expect(response.headers.has("x-robots-tag")).toBe(false);
        return (await response.text()).replaceAll("<!-- -->", "");
      }),
    );
    const versions = [
      ["en", "/tours"],
      ["de", "/de/tours"],
      ["x-default", "/tours"],
    ];
    for (const html of [english, live]) {
      expect(
        [...(html ?? "").matchAll(/rel="alternate" hrefLang="(.*?)" href="(.*?)"/g)].map(
          ([, ...link]) => link,
        ),
      ).toEqual(versions.map(([name, path]) => [name, `https://example.com${path}`]));
      expect(html).not.toContain("noindex");
      expect(html).not.toContain("/es/");
    }
    expect(english).toContain('<html lang="en"');
    expect(english).toContain('<link rel="canonical" href="https://example.com/tours"/>');
    expect(live).toContain('<html lang="de"');
    expect(live).toContain('<link rel="canonical" href="https://example.com/de/tours"/>');
    expect(live).toContain('<meta property="og:locale" content="de_DE"/>');
    expect(live).toContain('<meta property="og:locale:alternate" content="en_US"/>');
    expect(live).toContain('"name":"Kann ich stornieren?"');
    expect(live).toContain('"inLanguage":"de"');
    expect(live).toContain('<p id="self">Alle <a href="/de/tours">Touren</a> ansehen.</p>');

    const sitemap = await fetch(`${origin}/sitemap.xml`).then((response) => response.text());
    expect(sitemap.match(/<loc>[^<]*tours<\/loc>/g)).toEqual([
      "<loc>https://example.com/tours</loc>",
      "<loc>https://example.com/de/tours</loc>",
    ]);
    expect(sitemap).not.toContain("/es/");
  });

  it("serves the German twin at its own URL and at the page's", async () => {
    const twin = await get("/de/tours.md", "*/*");
    const text = await twin.text();
    expect(twin.status).toBe(200);
    expect(twin.headers.get("link")).toContain('</de/tours>; rel="canonical"');
    for (const translated of [
      "Touren",
      "Hallo, Ada. Sie haben 2 Plätze.",
      "Ja, bis zu 3.000-mal.",
      "Lesen Sie die [Referenz](https://example.com/reference).",
      "Alle [Touren](https://example.com/de/tours) ansehen.",
    ])
      expect(text).toContain(translated);
    const negotiated = await get("/de/tours", "text/markdown");
    expect(negotiated.headers.get("content-location")).toBe("/de/tours.md");
    expect(await negotiated.text()).toBe(text);

    const page = await get("/de/tours", "text/html");
    expect(page.headers.get("link")).toContain('</de/tours.md>; rel="alternate"');
    expect(await page.text()).toContain('type="text/markdown" href="/de/tours.md"');
    const english = await get("/tours", "text/html");
    expect(english.headers.get("link")).toContain('</tours.md>; rel="alternate"');
    expect(await english.text()).not.toContain("/de/tours.md");

    const draft = await get("/es/tours.md", "text/markdown");
    expect([draft.status, draft.headers.get("location")]).toEqual([307, "/tours.md"]);
  });

  it("lists live languages after English in llms.txt and llms-full.txt", async () => {
    const list = await readFile(join(root, "dist/client/llms.txt"), "utf8");
    expect(list.trimEnd()).toMatch(
      /\n## German\n\n- \[Touren\]\(https:\/\/example\.com\/de\/tours\.md\): Wohin es geht\.$/,
    );
    const full = await readFile(join(root, "dist/client/llms-full.txt"), "utf8");
    expect(full.indexOf("Sie haben 2 Plätze")).toBeGreaterThan(full.indexOf("You have 2 seats"));
    expect(list + full).not.toMatch(/\/es\//);
  });

  it("keeps claims, stored documents and heads in English", async () => {
    const stored = await readdir(join(root, ".pagegraph/documents"), { recursive: true });
    expect(stored).toContain("tours.json");
    expect(stored.filter((file) => /^(?:de|es)\b/.test(file))).toEqual([]);
    expect(await readFile(join(root, ".pagegraph/heads.json"), "utf8")).not.toMatch(
      /Touren|Planes/,
    );
  });

  it.each([
    ["withLanguages outside", (source: string) => source],
    [
      "withMarkdown outside",
      (source: string) =>
        source.replace(
          "withLanguages(withMarkdown(handler, { assets: env.ASSETS }))",
          "withMarkdown(withLanguages(handler), { assets: env.ASSETS })",
        ),
    ],
  ])(
    "composes both wrappers in dev, %s",
    async (_name, order) => {
      await writeFile(
        join(root, "src/server.ts"),
        order(await readFile(join(root, "src/server.ts"), "utf8")),
      );
      const dev = await start("dev");
      try {
        const ask = (path: string, accept: string) =>
          fetch(dev.url + path, { headers: { accept }, redirect: "manual" });
        const live = await ask("/de/tours", "text/markdown");
        expect(live.headers.get("content-type")).toContain("text/markdown");
        expect(await live.text()).toContain("Sie haben 2 Plätze");
        expect(await (await ask("/tours", "text/markdown")).text()).toContain("You have 2 seats");
        expect((await ask("/de/tours.md", "*/*")).status).toBe(200);
        expect((await ask("/es/tours.md", "*/*")).headers.get("location")).toBe("/tours.md");
        const draft = await ask("/es/tours", "text/html");
        expect(draft.headers.get("x-robots-tag")).toBe("noindex");
        const copy = await ask("/__pagegraph/languages.json", "*/*");
        expect(copy.status).toBe(200);
        const { pages } = (await copy.json()) as { pages: ReadonlyArray<{ path: string }> };
        expect(pages.map(({ path }) => path)).toEqual(["/plans", "/reference", "/tours"]);
        expect((await ask("/llms-full.txt", "*/*")).status).toBe(200);
      } finally {
        await stop(dev.child);
      }
    },
    90_000,
  );

  it("advertises a Markdown twin on the English page only", async () => {
    const english = await get("/reference", "text/html");
    expect(english.headers.get("link")).toContain('</reference.md>; rel="alternate"');
    expect(await english.text()).toContain('type="text/markdown"');
    const spanish = await get("/es/reference", "text/html");
    expect(spanish.headers.get("link") ?? "").not.toContain("markdown");
    const html = await spanish.text();
    expect(html).toContain('<link rel="canonical" href="https://example.com/es/reference"/>');
    // The router's payload may name the English page; no link may point at its twin.
    expect(html).not.toMatch(/<link[^>]*(?:markdown|\.md)/);
  });
});
