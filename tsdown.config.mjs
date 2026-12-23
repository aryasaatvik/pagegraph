// @ts-check
import { defineConfig } from "tsdown";
import { libraryAlwaysBundle } from "./scripts/bundle-policy.mjs";

// One entry per public `exports` subpath, plus `cli` for the `bin`.
//
// Runtime entries use portable graph/document code and their declared React/Start peers;
// `tests/package/entry-graph.test.ts` pins what they import. The prerender-worker entry
// forwards to the compiled application only in the non-deployed capture Worker.
// Build entries (`config`, `audit`, `claims`, `tanstack-start`, `oxlint`) load the app through
// Vite or drive Node I/O. Each has a `build-only/*` twin that the `workerd`/`worker`/`browser`
// export conditions resolve to, which throws a clear error at import.
//
// `tanstack-start/index` (the Vite plugin) and `cli` **bundle** `effect` and `@effect/*`: they use
// Effect internally, and resolving it from the app would require an app that has no Effect to
// install it, and one that does to match PageGraph's version. They build in their own passes so
// the shared library chunks, which `audit` and `claims` reach, keep Effect external: those two
// exchange Effect values with their caller. `vite` and `lighthouse` stay external everywhere.
//
// Declarations build once for every library entry, with Effect external, so the plugin's options
// share type identity with `pagegraph` and accept rules built with the app's own Effect.
/** @satisfies {import("tsdown").UserConfig} */
const base = {
  format: ["esm"],
  outDir: "dist",
  dts: false,
  sourcemap: true,
  platform: "neutral",
  loader: {
    ".md": "text",
    ".txt": "text",
  },
  // Neutral resolves no Node builtins, so `node:*` imports are declared external
  // here rather than left to be inferred with a warning.
  // `virtual:pagegraph/runtime` is resolved by the app's build through the plugin.
  deps: { neverBundle: [/^node:/, /^virtual:/] },
  // Emit `.js` (not `.mjs`) so the `exports` map points at plain `.js`; the
  // package is `type: module`, so `.js` is ESM.
  outExtensions: () => ({ js: ".js" }),
};

const libraryEntries = {
  index: "src/core/index.ts",
  react: "src/react/index.ts",
  config: "src/config/index.ts",
  claims: "src/claims.ts",
  audit: "src/audit/index.ts",
  oxlint: "src/oxlint/index.js",
  "tanstack-start/server": "src/tanstack-start/server.ts",
  "tanstack-start/markdown": "src/tanstack-start/markdown.tsx",
  "tanstack-start/react": "src/tanstack-start/react.tsx",
  "tanstack-start/languages": "src/tanstack-start/languages/index.ts",
  "tanstack-start/languages/client": "src/tanstack-start/languages/client.ts",
  "tanstack-start/languages/server": "src/tanstack-start/languages/server.ts",
  "tanstack-start/prerender-worker": "src/tanstack-start/prerender-worker.ts",
  "build-only/tanstack-start": "src/build-only/tanstack-start.ts",
  "build-only/config": "src/build-only/config.ts",
  "build-only/claims": "src/build-only/claims.ts",
  "build-only/audit": "src/build-only/audit.ts",
  "build-only/oxlint": "src/build-only/oxlint.ts",
};
const pluginEntry = { "tanstack-start/index": "src/tanstack-start/index.ts" };
const bundledEffect = [/^effect(\/|$)/, /^@effect\//];

export default defineConfig([
  {
    ...base,
    entry: libraryEntries,
    // Authored document hashes are synchronous and portable; consumers need no noble dependency.
    deps: { ...base.deps, alwaysBundle: libraryAlwaysBundle },
    // The first pass owns the clean; the others append.
    clean: true,
  },
  {
    ...base,
    entry: { ...libraryEntries, ...pluginEntry },
    // `schema-dts` is types-only: it is bundled into the `.d.ts` and erases from
    // the JS, which is what keeps `.`/`./react` free of runtime dependencies.
    dts: { emitDtsOnly: true },
    deps: { ...base.deps, alwaysBundle: libraryAlwaysBundle },
    clean: false,
  },
  {
    ...base,
    entry: pluginEntry,
    deps: { ...base.deps, alwaysBundle: [...libraryAlwaysBundle, ...bundledEffect] },
    clean: false,
  },
  {
    ...base,
    entry: { cli: "src/cli/bin.ts" },
    // Provider SDK dependencies can expose only main; the CLI runs in Node/Bun.
    inputOptions: { resolve: { mainFields: ["module", "main"] } },
    deps: {
      ...base.deps,
      alwaysBundle: [...bundledEffect, /^@earendil-works\/pi-/, /^@pi-ext\//],
    },
    clean: false,
  },
]);
