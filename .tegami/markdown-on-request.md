---
packages:
  pagegraph:
    type: minor
---

### Serve Markdown at a page's own URL

`withMarkdown` returns a page's Markdown twin when a client prefers `text/markdown`. Browsers
still get HTML. It works with captured twins and with `markdown: "source"` pages.

```ts
// src/server.ts
import handler from "@tanstack/react-start/server-entry";
import { env } from "cloudflare:workers";
import { withMarkdown } from "pagegraph/tanstack-start/markdown";

export default withMarkdown(handler, { assets: env.ASSETS });
```

On Cloudflare, list the pages that have twins in `assets.run_worker_first`, for example
`["/", "/pricing"]`. Without it, Cloudflare serves the prerendered HTML before your Worker runs.

### Breaking change — `withMarkdown` replaces `markdownRequest`

Replace `(await markdownRequest(request, options)) ?? handler.fetch(request, options)` with
`withMarkdown(handler).fetch(request, options)`. If your server entry answers `.md` URLs itself,
move that code into the `fetch` you pass to `withMarkdown`.

### Advertise Markdown twins

Heads from `createSeo` now include `<link rel="alternate" type="text/markdown">` on routes that
declare `staticData.markdown`. Update any test that expects only a canonical link.

### Serve llms-full.txt

`llmsFullTxt()` from `pagegraph/tanstack-start/server` serves the full text of every page
llms.txt lists. Past 5 MB it links the remaining pages. Set `maxBytes` to change the limit, and
prerender the route so each request doesn't read every twin.
