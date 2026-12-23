---
packages:
  pagegraph:
    type: minor
---

### Load routes that import stylesheets and assets

`pagegraph check` and the other graph commands now load routes that import `styles.css?url`, CSS
modules or images. They run the `buildStart` hook of your Vite plugins, so the route coverage gate
also fails `pagegraph check`. Remove `server.perEnvironmentStartEndDuringDev` from `vite.config.ts`
if you set it only for PageGraph.

### Keep previews off the production origin

- `robotsTxt`, `sitemapXml`, `llmsTxt` and `llmsSection` accept a runtime `{ origin, indexable }`.
  On any origin other than the configured one, robots.txt disallows everything unless you pass
  `indexable: true`.
- Breaking: a build with `indexable: false` no longer writes its configured origin into sitemap.xml
  or llms.txt. As route handlers (`GET: sitemapXml`) they use the origin that was requested. If you
  call them yourself, pass `{ origin }` or the handler's context; without one, sitemap.xml is empty
  and llms.txt links are root-relative.

### Omit the search target on a site without search

`website` and `website.searchPath` in `createSeo` are optional. Without a `searchPath`, the WebSite
JSON-LD has no `SearchAction`. Remove a placeholder path you added only to satisfy the type.

### Check titles and descriptions of every declared head

`duplicate-title`, `duplicate-description` and `description-length` now cover routes that declare a
`head`, and a new `title-length` rule reports titles under 10 or over 70 characters. All four are
editorial: they warn and never fail `pagegraph check`. A test that expects `checkGraph` to return no
violations at all may need `hasStructuralViolations` instead. Duplicate titles are compared after
the title template.

### Report a failed audit fetch as a failed fetch

`pagegraph audit` reports a page it could not fetch as `fetch-failed`, a refused request (HTTP 401,
403, 407, 429 or 451) as `fetch-blocked`, and any other unsuccessful status as `http-status`. It no
longer adds missing-title, missing-description and missing-canonical findings for that page. Titles,
descriptions and canonical URLs are decoded before they are measured or compared, so `&#x27;` counts
as one character. Take a new baseline if you compare reports with `pagegraph diff`.
