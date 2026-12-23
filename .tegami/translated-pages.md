---
packages:
  pagegraph:
    type: minor
---

### Publish translated pages

Set `languages: { default: "en", es: { status: "draft", pages: ["/pricing"] } }` in `pagegraph()`
to serve Spanish at `/es/pricing`. Wrap your router in `localizeRouter` and your server handler in
`withLanguages`, in either order with `withMarkdown`. The build records the page's copy in
`pagegraph/locales/es.json` and names every message without a translation.

Existing `<T>`, `<Title>` and static heads need no changes. Use the new `useT`, `translator`,
`Var`, `Plural` and `useLanguage` for strings, dynamic heads, runtime values and `Intl`.

A draft page answers `noindex`, shows English for missing translations and stays out of the sitemap,
`llms.txt` and Markdown twins. Set `status: "live"` to publish it with its own canonical,
`hreflang` links, translated structured data and a Markdown twin at `/es/pricing.md`. A live build
fails until every translation is present, valid, current and reviewed.

`pagegraph check` compares titles and descriptions within each language. With `--site`, it reports
one-sided `hreflang` links, drafts that leaked into the sitemap or alternates, and canonicals that
point at another language.
