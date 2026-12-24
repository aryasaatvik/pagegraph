---
packages:
  pagegraph:
    type: minor
---

### Translate page heads and copy shown after a click

Use `staticData.seo.head` as a function of `t` to fill values into titles and descriptions
and translate your own `jsonLd`. Keep `head: seo.head`. The function must depend only on `t`
and translates only what you pass to `t`. A plain object leaves your `jsonLd` text unchanged.

Import `UnrenderedCopy` from `pagegraph/react` to list `t()` messages for menus, dialogs and
errors. It renders nothing and stays out of the Markdown twin. In a route's `head`, use
`pageLanguage(match)` for `Intl` formatters.

`pagegraph translate review --meaning` reports calls, tokens and cost after checking new messages.
Limit spending with `--max-cost`. Commit `.pagegraph/decisions/meaning/` to reuse the answers.

### Upgrade live languages before deploying

**Your next build fails if a live language has new messages that still need translation or review.**
Run `vite build` to record keywords, article tags, custom fact wording and items in `fact.list`.
Run `pagegraph translate`, then `pagegraph translate review`. Repeat the review command with
`--approve <code>` using the printed code. Rebuild and commit the language files. The first edit may reformat page lists to match oxfmt.

The build approves exact glossary matches, sizes such as `512×512` and placeholder-only messages.
It preserves existing translations. Prices, percentages, decimals and dates such as `12/24`
still need translation.

### Fixes

- Collection pages inherit their route's `robots`. With `noindex`, they leave the sitemap and
  `llms.txt`. `pagegraph check` reports a conflicting sitemap policy.
- Listings in `llms.txt` and `llms-full.txt` omit the route's `titleTemplate` suffix.
- Blank lines between paragraphs in Markdown list items no longer contain spaces. You may need
  to run `pagegraph markdown lock` and `pagegraph claims check` once and commit the changes.
- `pagegraph/no-bare-text` checks every file matching `files`, even without a `pagegraph/react` import.
