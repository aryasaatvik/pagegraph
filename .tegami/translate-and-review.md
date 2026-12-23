---
packages:
  pagegraph:
    type: minor
---

### Translate and review pages

Run `pagegraph translate --dry-run` to estimate the cost of translating missing and changed copy.
Set `OPENROUTER_API_KEY` and run `pagegraph translate` to use a model through OpenRouter.
Limit spending with `--max-cost`. Set a style and glossary per language. For Spanish, use
`languages.es.translate`.

Compare each translation with the English using `pagegraph translate review`. Add `--meaning` to
flag possible changes in meaning for closer review. This check approves nothing and blocks
nothing. Its accuracy was measured only on Spanish.

To approve the list, repeat the review command with `--approve` and the printed code.
Approval copies `translation` into `reviewed`. If you edit either field so the texts differ,
the translation needs review again.

A translation is stale when the English has changed. On live pages, stale or unreviewed
translations cause both the build and `pagegraph check` to fail. Run `pagegraph translate prune` to remove
translations that no page uses.
