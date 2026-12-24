---
packages:
  pagegraph:
    type: patch
---

### Use `ForHumans` cells in only some table rows

If only some rows had `ForHumans` cells, generating the page's Markdown failed with
"Document table rows need equal, nonempty cells". PageGraph now fills the gaps with blank cells
when checking claims, including in custom section kinds that use `md.table()`. Public Markdown
still leaves out human-only cells, and recorded claim answers stay valid.
