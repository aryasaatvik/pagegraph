import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import { buildSeoGraph } from "../../src/core/graph";
import { encodeLocale } from "../../src/languages/locale-file";
import { messageId } from "../../src/languages/message";
import { resolveLanguages } from "../../src/tanstack-start/languages/config";
import { graphLanguages } from "../../src/tanstack-start/languages/translations";

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "pagegraph-languages-"));
  await mkdir(join(root, "pagegraph/locales"), { recursive: true });
  const entry = (source: string, translation: string) => [
    messageId([source]),
    { source, translation, reviewed: false, pages: ["/home"] },
  ];
  await writeFile(
    join(root, "pagegraph/locales/es.json"),
    encodeLocale({
      version: 1,
      messages: Object.fromEntries([
        entry("Home", "Inicio"),
        entry("Start here.", "Empieza aquí."),
        entry("Guide", "Guía"),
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
    es: { status: "live", pages: ["/home", "/new", "/guides/*"] },
  });
  if (languages === undefined) throw new Error("Expected languages");
  const { translations } = await graphLanguages(graph, languages, root);
  expect(translations.map(({ path, title, description }) => [path, title, description])).toEqual([
    ["/es/guides/a", "Guía | Guide", "Empieza aquí."],
    ["/es/home", "Home | Inicio | Inicio", "Empieza aquí."],
    ["/es/new", "New", "Not translated."],
  ]);
});
