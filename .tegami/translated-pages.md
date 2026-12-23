---
packages:
  pagegraph:
    type: minor
---

### Preview translated pages

Set `languages: { default: "en", es: { status: "draft", pages: ["/pricing"] } }` in `pagegraph()`
to serve Spanish at `/es/pricing`. Wrap your router in `localizeRouter` and your server handler in
`withLanguages`. The build records the page's copy in `pagegraph/locales/es.json` and names every
message without a translation. Missing translations show English.

Existing `<T>`, `<Title>` and static heads need no changes. Use the new `useT`, `translator`,
`Var`, `Plural` and `useLanguage` for strings, dynamic heads, runtime values and `Intl`.

Translated pages are drafts. They answer `noindex` and stay out of the sitemap, `llms.txt` and
Markdown twins. `status: "live"` fails the build until PageGraph can publish language alternates.
