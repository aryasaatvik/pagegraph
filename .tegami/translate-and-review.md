---
packages:
  pagegraph:
    type: minor
---

### Translate and review pages

`pagegraph translate` fills missing and changed translations with a model through OpenRouter. Use
`--dry-run` for the cost and `--max-cost` to limit spending. Set a style and glossary for each
language in `languages.es.translate`.

`pagegraph translate review` lists translations beside their English and approves the ones it
listed. `--meaning` marks those that may not mean what the English says.

Live builds and `pagegraph check` now also fail when the English changed since it was translated or
when no one approved the translation. A message's `reviewed` field holds the approved translation, so
editing either ends the approval. `pagegraph translate prune` removes translations no page uses.
