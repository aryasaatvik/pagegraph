---
packages:
  pagegraph:
    type: minor
---

### Breaking change — replace `claimsRunOptions` with `claimsRuns`

Update calls to `claimsRunOptions` to use `claimsRuns` and handle the array it returns.
You get one run per distinct scope, the set of facts and context a rule needs.

If your own `loadGraph` returns `pagegraph` settings, add `environment` to those settings.
An environment is a way you build or run your app, such as a production build.
Use a name like `build-production`.

### Limit which questions PageGraph asks again

By default, every rule sees every fact and all context. Use `claims.scopes` to list what each
rule needs. You can now name policy texts in `claims.context` and select them by name.

When a fact changes, PageGraph asks again for rules that include it and for all rules on sections
that render it. If you omit a fact and the section doesn't render it, the model can't tell when
the copy contradicts it.

Upgrading reuses existing answers without model calls. To keep those answers when you first add
scopes, leave copy, facts, context and rules unchanged. Run `pagegraph claims check` once and
commit the result.

### Remove unused answers

`pagegraph claims check` now records the answers each environment uses in
`.pagegraph/decisions/claims/usage/`. Commit these files with the answers. `pagegraph check` and
`pagegraph claims check` report how many answers are unused.

Before pruning, run `pagegraph claims check` in every environment with its own answers.
Then run `pagegraph claims prune --environment build-production`, repeating `--environment` for
each environment you checked.
