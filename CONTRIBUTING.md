# Contributing

Use Bun 1.5.0 (pinned in `package.json`) and Node.js 24 for the packed-consumer checks.
The packed CLI must pass the same checks on both runtimes. CI also runs them on
Node 22.19, the oldest supported release.

```sh
bun install --frozen-lockfile
bun run verify
bun run build
bun run test:artifact
```

The install-time `prepare` hook builds the package so local consumers can resolve its exports.

| Command           | Contract                                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verify`          | Check formatting, lint, source/tests/automation types, and normal offline tests.                                                                                                                                                                                                            |
| `build`           | Build the supported library entries, declarations, and standalone CLI.                                                                                                                                                                                                                      |
| `test:artifact`   | Pack the library, including the prepack build. Check exports, types, CLI behavior, and runtime import boundaries in an isolated consumer. Test the README quick start in a fresh Start app, `examples/languages` in Chrome, and a CLI-only install. Requires registry downloads and Chrome. |
| `release:check`   | Run `verify` and `test:artifact` in sequence before publication.                                                                                                                                                                                                                            |
| `release:version` | Prepare Tegami version metadata. Review manifest, changelog, and publish-lock changes.                                                                                                                                                                                                      |
| `release:publish` | Run the gated Tegami CI version-PR/publication route used by the Publish workflow.                                                                                                                                                                                                          |

`bun check` checks types in the current project. In `site/`, use `bun run typecheck` to generate
MDX types first and `bun run seo:check` to sync media and run `pagegraph check`.
The check writes only ignored media and generated files. Run `bun run build` in
`site/` to refresh the tracked `src/routeTree.gen.ts` after changing routes.

`bun run format` writes formatting. Run `format:check`, `lint`, `typecheck`, or `test` individually
with `bun run`. The scripts use Bun’s built-in formatter, linter, and type checker. Bun reads
`.oxfmtrc.json` and `.oxlintrc.json`. The plugin tests use Oxlint’s rule tester, and the
packed-consumer check runs TypeScript’s `tsc`.

Each README quick start code block that starts with `// <path>` must contain a complete file.
The quick start check writes these blocks to `tests/fixtures/quick-start-app`.

Normal tests use temporary fixtures, local servers, and scripted model responses rather than live
provider accounts. Keep generated fixture output out of commits.

## Releases

Add a release note with `bun run tegami`, which opens Tegami's changelog editor, or write a Markdown
file under `.tegami/` by hand:

```md
---
packages:
  pagegraph:
    type: patch
---

### What changed for users
```

Every push to `main` runs the serialized Publish workflow. Pending notes produce a version PR;
ordinary code PRs and version PRs run the same full CI. The Actions bot opens the version PR, so
GitHub holds its CI run until a maintainer approves it. When version metadata lands, Tegami
preflights pending packages and its `afterPreflight` hook runs `release:check` at that checkout
before publication. A failed gate aborts publication.
The existing npm trusted-publishing route then publishes, pushes tags, and creates GitHub releases.

Use `release:check` for validation. Do not run `release:publish`, `tegami publish`, status, or dry-run
commands as routine checks: publication can write to npm/GitHub and preflight can invoke the gate.
