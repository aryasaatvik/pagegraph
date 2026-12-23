import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { root } from "./consumer";
import { documentedFiles, documentedInstall, quickStartFiles } from "./quick-start";

const read = (file: string) => readFile(path.join(root, file), "utf8");

test("the README quick start names every file the clean-install check writes", async () => {
  const readme = await read("README.md");
  expect(documentedInstall(readme)).toEqual(["pagegraph"]);
  expect([...quickStartFiles(readme).keys()].toSorted()).toEqual([
    "pagegraph.config.ts",
    "src/lib/seo.ts",
    "src/lib/seo/collections.ts",
    "src/routes/(marketing)/pricing.tsx",
    "src/routes/robots[.]txt.ts",
    "vite.config.ts",
  ]);
});

test("the docs site quick start documents the files the README check proves", async () => {
  expect(documentedFiles(await read("site/content/docs/quick-start.mdx"))).toEqual(
    quickStartFiles(await read("README.md")),
  );
});
