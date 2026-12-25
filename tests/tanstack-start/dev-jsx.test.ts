import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it, vi } from "vitest";

import { tanstackStartGraph } from "../../src/tanstack-start/load";

const fixture = fileURLToPath(new URL("../fixtures/tanstack-start-app", import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
});

// React picks its development or production files once per process, so this test needs its own file.
it("evaluates content that a plugin compiled to development JSX", async () => {
  vi.stubEnv("NODE_ENV", undefined);
  const root = mkdtempSync(join(fixture, "..", ".tmp-dev-jsx-"));
  try {
    cpSync(fixture, root, { recursive: true });
    const collections = join(root, "src/collections.ts");
    // What an MDX plugin emits under `serve` for a table of contents whose heading holds code.
    writeFileSync(
      collections,
      `import { Fragment, jsxDEV } from "react/jsx-dev-runtime";
${readFileSync(collections, "utf8")}
const heading = jsxDEV(Fragment, { children: ["Use ", jsxDEV("code", { children: "t" }, "code", false)] }, "heading", true, undefined, undefined);
if (heading.key !== "heading" || heading.props.children[1].type !== "code") throw new Error("wrong element");
`,
    );
    const { graph } = await tanstackStartGraph({ root })();
    expect(process.env["NODE_ENV"]).toBe("production");
    expect(graph.nodes.size).toBeGreaterThan(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
