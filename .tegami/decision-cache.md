---
packages:
  pagegraph:
    type: minor
---

### Ask only the claims questions an edit affects

Add `claims.scopes` to list the facts and context each rule needs. Editing a fact then asks again
only for rules that list it and sections that render it. Without a scope, a rule still sees every
fact and all context.

`claims.context` also accepts named texts, so a scope can select some of them.

**Upgrading costs nothing.** Existing answers stay valid with no model calls. To adopt scopes
without asking again, add them in a commit that changes no copy, facts, context or rules, run
`pagegraph claims check` once, then commit the result.

### Remove claims answers you no longer use

`pagegraph claims check` now records the answers each environment uses in
`.pagegraph/decisions/claims/usage/`. Commit these files with the answers. `pagegraph check` and
`pagegraph claims check` report how many answers are unused.

Run `pagegraph claims check` in every environment that has its own answers, then delete the rest:
`pagegraph claims prune --environment build-production`. Repeat `--environment` for each one.

### Breaking change: `claimsRunOptions` is now `claimsRuns`

It returns one run per rule scope. If your own `loadGraph` returns `pagegraph` settings, add
`environment`, a name such as `build-production`.
