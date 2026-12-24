import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import { buildSeoGraph } from "../../src/core/graph";
import { encodeLocale } from "../../src/languages/locale-file";
import { messageId, templateTree } from "../../src/languages/message";
import type { Translate } from "../../src/languages/format";
import { resolveLanguages } from "../../src/tanstack-start/languages/config";
import { graphLanguages } from "../../src/tanstack-start/languages/translations";

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "pagegraph-languages-"));
  await mkdir(join(root, "pagegraph/locales"), { recursive: true });
  const entry = (source: string, translation: string) => [
    messageId([source]),
    { source, translation, reviewed: "", pages: ["/home"] },
  ];
  await writeFile(
    join(root, "pagegraph/locales/es.json"),
    encodeLocale({
      version: 1,
      messages: Object.fromEntries([
        entry("Home", "Inicio"),
        entry("Start here.", "Empieza aquí."),
        entry("Guide", "Guía"),
        [
          messageId(templateTree("From ${price}")),
          { source: "From ${price}", translation: "Desde {price} $", reviewed: "", pages: [] },
        ],
      ]),
    }),
  );
});
afterAll(() => rm(root, { recursive: true, force: true }));

it("lists translated pages with the titles their heads render", async () => {
  const route = (path: string, seo: object, children: ReadonlyArray<object> = []) => ({
    options: { path, staticData: { seo: { kind: "page", ...seo } } },
    children,
  });
  const graph = buildSeoGraph({
    routeTree: route("/", {}, [
      route("home", {
        titleTemplate: "Home | %s | %s",
        head: { title: "Home", description: "Start here." },
      }),
      route("new", { head: { title: "New", description: "Not translated." } }),
      route("offer", {
        titleTemplate: "%s | Guide",
        head: (t: Translate) => ({
          title: t("Home"),
          description: t("From ${price}", { price: 9 }),
        }),
      }),
      route("guides", { titleTemplate: "%s | Guide" }),
    ]) as never,
    collections: [
      {
        route: "/guides",
        source: "guides",
        instances: [{ path: "/guides/a", title: "Guide", description: "Start here." }],
      },
    ],
  });
  const languages = resolveLanguages({
    default: "en",
    es: { status: "live", pages: ["/home", "/new", "/offer", "/guides/*"] },
  });
  if (languages === undefined) throw new Error("Expected languages");
  const { translations } = await graphLanguages(graph, languages, root);
  expect(translations.map(({ path, title, description }) => [path, title, description])).toEqual([
    ["/es/guides/a", "Guía | Guide", "Empieza aquí."],
    ["/es/home", "Home | Inicio | Inicio", "Empieza aquí."],
    ["/es/new", "New", "Not translated."],
    ["/es/offer", "Inicio | Guide", "Desde 9 $"],
  ]);
  // llms.txt lists the page's own title, without the site's suffix.
  expect(translations.map(({ pageTitle }) => pageTitle)).toEqual([
    "Guía",
    "Inicio",
    undefined,
    "Inicio",
  ]);
  expect(graph.nodes.get("/offer")?.head).toMatchObject({
    title: "Home | Guide",
    pageTitle: "Home",
    description: "From $9",
  });
});
