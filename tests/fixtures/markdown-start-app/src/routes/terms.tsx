import { createFileRoute } from "@tanstack/react-router";

import { seo } from "../seo";

/** Kept out of search, and prerendered along with its Markdown source. */
export const Route = createFileRoute("/terms")({
  staticData: {
    markdown: "source",
    seo: {
      kind: "page",
      robots: "noindex, follow",
      head: { title: "Terms of service", description: "What you agree to." },
    },
  },
  head: seo.head,
  component: () => <h1>Terms of service</h1>,
});
