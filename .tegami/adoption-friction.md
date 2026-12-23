---
packages:
  pagegraph:
    type: minor
---

### Keep build output when the CLI loads your app

`pagegraph check` and other graph commands no longer make Vite plugins behave as if a build is
starting. With `@cloudflare/vite-plugin` and a `cloudflare.config.ts`, `check` deleted the whole
`.cloudflare/output` directory, so `build && check && deploy` had nothing to deploy.

Your `vite.config.ts` still receives `command: "build"`, but plugin hooks now see `serve`. If a
plugin computes a value your routes read from the command, such as a `define`, set that value in
the config file instead.

When `NODE_ENV` is unset, these commands now default it to `production`, as `vite build` does,
instead of `development`.

### Breaking change — the home page URL always ends in a slash

`sitemap.xml` and the Organization and WebSite JSON-LD now write the home page as
`https://example.com/`, as the canonical and `og:url` already did. Update tests that expect it
without the slash. `pageUrl(origin, path)` from `pagegraph` returns the same form for your own links.

### Breaking change — `noindex` in a page's `head` removes it from the sitemap

A page that declares `noindex` only in `staticData.seo.head.robots` used to stay in the sitemap.
PageGraph now uses the value the page renders everywhere: `head.robots`, then the route's `robots`.
`none` counts as `noindex`. If the route also declares a `sitemap` policy, `pagegraph check` now
fails with `sitemap-noindex-contradiction`: remove the policy or set `sitemap: false`.

### Breaking change — Article JSON-LD describes the post

The Article `headline` is now the page's `ogTitle` or `title`, without the route's `titleTemplate`
suffix. `site.defaultImage` is optional. If you set it to a logo only to satisfy the type, remove
it, and articles without an image omit `image`. Set `article.type` to `"BlogPosting"` or
`"NewsArticle"` to emit those types.

### Let crawlers read a preview's `noindex`

A host with `indexable: false` disallows all crawling, which also hides any `noindex` the host sends.
Set `robots: { crawlWhenNotIndexable: true }` to allow crawling there. The host must send
`noindex` itself, for example as an `X-Robots-Tag` header. The default is unchanged.

### Enforce SEO coverage without route groups

Set `routeConfig: { enforceCoverageIn: "all" }` to fail the build when any page declares neither
`staticData` nor `head`. `outputPath` and `publicGroups` are now optional, and the coverage gate
skips routes that match `exclude`.

### Smaller fixes

- In dev, adding or deleting a content file that `import.meta.glob` matches updates the sitemap
  without a restart.
- `changeFrequency` accepts every value the sitemap protocol defines.
