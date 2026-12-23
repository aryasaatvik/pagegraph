---
packages:
  pagegraph:
    type: minor
---

### Run the CLI on Node or Bun

The `pagegraph` CLI no longer needs Bun. It runs on Node `^22.19.0 || >=24` and on Bun, with the same
commands and output. On Node it also reads `.env` files from the working directory, as Bun does.

Breaking: the installed `pagegraph` command now starts with Node. Bun projects have two things to
check:

- To keep running it on Bun, call `bunx --bun pagegraph`. A machine without Node needs no change,
  because Bun runs the command itself.
- Node strips types from `pagegraph.config.ts` and does not compile it. Move enums, `.tsx` imports
  and `tsconfig.json` path aliases out of the config, or run it on Bun. Relative imports without an
  extension work on both.
