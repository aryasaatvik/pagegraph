---
packages:
  pagegraph:
    type: minor
---

### Install PageGraph with `bun add pagegraph`

That's all a TanStack Start app needs. The Vite plugin and CLI bundle Effect, so your app can
omit `effect` or pin its own version. PageGraph now installs `@tanstack/router-generator` as a
regular dependency. Framework peers are optional, so you can run `pagegraph --version` and
`pagegraph audit <url>` without Vite or TanStack Start.

Remove `effect`, `@effect/platform-bun`, `@effect/ai-typesafe` and `@tanstack/router-generator`
if you installed them only for PageGraph. Keep `effect` if you use `pagegraph/audit` or
`pagegraph/claims`. Both exchange Effect values with your code and now accept `^4.0.6`
(previously `^4.1.2`).

### Breaking change — PageGraph now supports only TanStack Start

You can still run `pagegraph audit` on any website.

- **Replace `viteGraphLoader`.** `pagegraph/config` no longer exports it or the types
  `ViteGraphLoaderOptions` and `GraphLoaderInput`. Import `pagegraph` and `tanstackStartGraph`
  from `pagegraph/tanstack-start`. Register `pagegraph()` in `vite.config.ts` and set
  `loadGraph: tanstackStartGraph({ root: import.meta.dirname })` in your PageGraph config.
- **Replace `pagegraph/vite`.** The entry point is gone. Replace `seoRouteConfig(options)`
  with `pagegraph({ origin, routeConfig: options })`. Move `routesDirectory` to the top level
  of `pagegraph()` and keep all other options in `routeConfig`.
- **Update custom `loadGraph` functions.** Read the evaluation settings (`command`, `mode`)
  from the first argument instead of the second. Only `viteGraphLoader` used the old first
  argument.
