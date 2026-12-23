import { createFileRoute } from "@tanstack/react-router";

import { seo } from "../seo";

/** Rendered per request, like its Markdown source in `reference[.]md.ts`. */
export const Route = createFileRoute("/reference")({
  staticData: {
    markdown: "source",
    llms: "Reference",
    seo: { kind: "page", head: { title: "API reference", description: "Every endpoint." } },
  },
  head: seo.head,
  headers: () => ({ vary: "Cookie", "cache-control": "public, s-maxage=60" }),
  component: () => <h1>API reference</h1>,
});
