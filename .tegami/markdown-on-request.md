---
packages:
  pagegraph:
    type: minor
---

### Breaking change — replace `markdownRequest` with `withMarkdown`

In your server entry, replace `(await markdownRequest(request, options)) ?? handler.fetch(request, options)`
with `withMarkdown(handler).fetch(request, options)`. If you serve `.md` URLs yourself, move that
code into the `fetch` method you pass to `withMarkdown`.

### Serve Markdown at the page URL

Wrap your Start handler with `withMarkdown` to serve a page's twin when the client prefers
`text/markdown`. Browsers still get HTML. This works for both captured twins and
`markdown: "source"` pages.

```ts
// src/server.ts
import handler from "@tanstack/react-start/server-entry";
import { env } from "cloudflare:workers";
import { withMarkdown } from "pagegraph/tanstack-start/markdown";

export default withMarkdown(handler, { assets: env.ASSETS });
```

On Cloudflare, list the pages that have twins in `assets.run_worker_first`, for example
`["/", "/pricing"]`. Without it, Cloudflare serves the prerendered HTML before your Worker runs.

### Link to Markdown twins from HTML

On routes that declare `staticData.markdown`, `createSeo` now adds
`<link rel="alternate" type="text/markdown">` to the page head. Update any tests that expect
only a canonical link.

### Serve llms-full.txt

Use `llmsFullTxt()` from `pagegraph/tanstack-start/server` to include the full text of pages
listed in llms.txt. By default, it includes up to 5 MB of page text and links to the remaining
pages. Set `maxBytes` to change the limit. Prerender the route to avoid reading twins on every
request.
