---
packages:
  pagegraph:
    type: patch
---

### Fix graph commands for formatted MDX headings

Since 0.21.0, `pagegraph check` and other graph commands could fail with `jsxDEV is not a function`
when a collection loaded Fumadocs MDX with inline code or other formatting in a heading.
These commands now work on Node and Bun even when `NODE_ENV` is unset or set to `production`.
If you set `NODE_ENV=development` to work around the error, you can remove it.
