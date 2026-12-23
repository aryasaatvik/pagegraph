---
packages:
  pagegraph:
    type: minor
---

### Breaking change — the installed `pagegraph` command now defaults to Node

Use `bunx --bun pagegraph` to keep running the CLI on Bun. If Node isn't installed, no change
is needed. Bun runs the command itself.

To run on Node, remove enums, `.tsx` imports and `tsconfig.json` path aliases from
`pagegraph.config.ts`. Node strips types without compiling the config.

The CLI supports Node `^22.19.0 || >=24` and Bun with the same commands and output. Both
support relative imports without extensions and read `.env` files from the working directory.
