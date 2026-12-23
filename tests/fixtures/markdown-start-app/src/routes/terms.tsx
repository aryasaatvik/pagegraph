import { createFileRoute } from "@tanstack/react-router";

import { seo } from "../seo";

/** Kept out of search, and prerendered along with its Markdown source. */
export const Route = createFileRoute("/terms")({
  staticData: {
    markdown: "source",
    seo: {
      kind: "page",
      head: {
        title: "Terms of service",
        description: "What you agree to.",
        robots: "noindex, follow",
      },
    },
  },
  head: seo.head,
  component: () => <h1>Terms of service</h1>,
});
