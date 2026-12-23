---
packages:
  pagegraph:
    type: minor
---

### Install PageGraph with one command, for TanStack Start only

`bun add pagegraph` is now the whole install for a TanStack Start app. The Vite plugin and the CLI
bundle their own Effect, so an app needs no `effect`, and one that has it can pin its own version.
`@tanstack/router-generator` is a regular dependency. The framework peers are optional, so
`pagegraph --version` and `pagegraph audit <url>` run where neither Vite nor TanStack Start is
installed.

Remove `effect`, `@effect/platform-bun`, `@effect/ai-typesafe` and `@tanstack/router-generator` from
an app that installed them only for PageGraph. `pagegraph/audit` and `pagegraph/claims` still need
`effect`, because they exchange Effect values with your code. Their supported range widens from
`^4.1.2` to `^4.0.6`.

### Remove the setup for apps without TanStack Start

Breaking: PageGraph supports TanStack Start only. `pagegraph audit` still works on any website.

- `viteGraphLoader` and its `ViteGraphLoaderOptions` and `GraphLoaderInput` types are gone from
  `pagegraph/config`. Register `pagegraph()` in `vite.config.ts` and use
  `loadGraph: tanstackStartGraph({ root: import.meta.dirname })`, both from
  `pagegraph/tanstack-start`.
- The `pagegraph/vite` entry is gone. Move `seoRouteConfig(options)` to
  `pagegraph({ origin, routeConfig: options })`; the options are the same, except that
  `routesDirectory` moves up to `pagegraph()`.
- A custom `loadGraph` receives the evaluation settings (`command`, `mode`) as its first argument.
  It used to be the second, after an input that only `viteGraphLoader` read.
