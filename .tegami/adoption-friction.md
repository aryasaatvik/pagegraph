---
packages:
  pagegraph:
    type: minor
---

### `pagegraph check` no longer deletes your Cloudflare build

With `@cloudflare/vite-plugin` and a `cloudflare.config.ts` file, `pagegraph check` used to delete
`.cloudflare/output` after the build. That left nothing to deploy in `build && check && deploy`.

### Breaking changes to check when upgrading

- **Home page URL.** Update tests that expect `https://example.com` without the trailing slash.
  `sitemap.xml` and the Organization and WebSite JSON-LD now use `https://example.com/`, matching
  the canonical URL and `og:url`. Use `pageUrl(origin, path)` from `pagegraph` for the same format
  in your own links.
- **Article headlines.** Check the `headline` in your Article JSON-LD. PageGraph now uses
  `ogTitle` if present, otherwise `title`, without the route's `titleTemplate` suffix.
- **Sitemap pages with `noindex`.** If a route requests sitemap inclusion but sets `noindex` in
  `staticData.seo.head.robots`, PageGraph now excludes it from the sitemap and `pagegraph check`
  fails with `sitemap-noindex-contradiction`. Remove the `sitemap` policy or set `sitemap: false`.
  PageGraph now uses the rendered robots value everywhere. `head.robots` takes precedence over
  the route's `robots`, and `none` counts as `noindex`.

### How graph commands load your Vite config

`pagegraph check` and other graph commands still pass `command: "build"` to `vite.config.ts`,
but plugin hooks now see `serve`. If a plugin uses the command to compute a value your routes
read, such as a `define`, set that value in `vite.config.ts` instead.

When `NODE_ENV` is unset, these commands now default to `production` instead of `development`,
matching `vite build`.

### Choose the Article image and type

`site.defaultImage` is now optional. If you set it to a logo only to satisfy the type, remove it.
Articles without an image then omit `image` from JSON-LD. Set `article.type` to `"BlogPosting"`
or `"NewsArticle"` to emit that type.

### Let crawlers read a preview's `noindex`

By default, `indexable: false` blocks all crawling, so crawlers can't read the host's `noindex`.
Set `robots: { crawlWhenNotIndexable: true }` to allow crawling. The host must send its own
`noindex`, for example in an `X-Robots-Tag` header.

### Enforce SEO coverage without route groups

Set `routeConfig: { enforceCoverageIn: "all" }` to fail the build when any page declares neither
`staticData` nor `head`. `outputPath` and `publicGroups` are now optional, and the coverage gate
skips routes that match `exclude`.

### Smaller fixes

- In dev, adding or deleting a content file that `import.meta.glob` matches updates the sitemap
  without a restart.
- `changeFrequency` accepts every value the sitemap protocol defines.
