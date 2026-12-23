---
packages:
  pagegraph:
    type: minor
---

### Publish translated pages

Set `languages: { default: "en", es: { status: "draft", pages: ["/pricing"] } }` in `pagegraph()`
to preview Spanish at `/es/pricing`. Wrap your router with `localizeRouter` and your server handler
with `withLanguages`. If you use `withMarkdown`, the wrappers work in either order.

The build records messages in `pagegraph/locales/es.json` and lists missing translations.
`<T>`, `<Title>` and static heads work unchanged. Use `useT` for strings, `translator` for dynamic
heads, `Var` and `Plural` for runtime values, and `useLanguage` for `Intl` formatters.

Draft pages serve `noindex` and show English where translations are missing. They have no
Markdown twins and stay out of the sitemap and `llms.txt`. Once every translation is present,
valid, current and approved, set `status: "live"` to publish. Otherwise the live build fails.

Each live page has its own canonical URL, `hreflang` links and translated structured data.
With `markdown: "rendered"`, the Spanish twin is available at `/es/pricing.md`.

`pagegraph check` compares titles and descriptions within each language. Add `--site` to find
one-sided `hreflang` links, drafts in the sitemap or alternates, and canonical URLs that point
to another language.
