---
packages:
  pagegraph:
    type: minor
---

### Load routes that import stylesheets and assets

`pagegraph check` and other graph commands now load routes that import `styles.css?url`, CSS
modules or images. They run your Vite plugins' `buildStart` hooks, so a failed route coverage
gate now fails `pagegraph check`. Remove `server.perEnvironmentStartEndDuringDev` from
`vite.config.ts` if you set it only for PageGraph.

### Breaking change — pass the preview origin when calling crawler helpers directly

With `indexable: false`, sitemap.xml and llms.txt no longer fall back to the configured origin.
Use `GET: sitemapXml` and `GET: llmsTxt()` to use the request origin. For direct calls, pass
`{ origin }` to `sitemapXml` or `llmsTxt`, or pass the request context to the handler.
Without either, sitemap.xml is empty and llms.txt links are root-relative.

`robotsTxt`, `sitemapXml`, `llmsTxt` and `llmsSection` now accept `{ origin, indexable }` at
runtime. If you pass a different origin from the configured one, `robotsTxt` disallows all
crawlers unless you also pass `indexable: true`.

### Omit the search target on sites without search

Remove any placeholder `searchPath` you added to satisfy the type. Both `website` and
`website.searchPath` are optional in `createSeo`. Without `searchPath`, the WebSite JSON-LD
omits `SearchAction`.

### Check titles and descriptions on routes that declare a `head`

`duplicate-title`, `duplicate-description` and `description-length` now check these routes.
PageGraph compares titles after applying the title template. The new `title-length` rule
flags titles under 10 or over 70 characters.

All four rules issue editorial warnings and never fail `pagegraph check`. If your tests
expect `checkGraph` to return no violations, you may need to use `hasStructuralViolations`
instead.

### Distinguish failed requests from missing metadata

If you compare reports with `pagegraph diff`, take a new baseline. `pagegraph audit` now
reports `fetch-failed` when it can't fetch a page, `fetch-blocked` for HTTP 401, 403, 407,
429 or 451, and `http-status` for other unsuccessful responses. It skips missing-title,
missing-description and missing-canonical findings for those pages.

The audit now decodes titles, descriptions and canonical URLs before measuring or comparing
them, so `&#x27;` counts as one character.
